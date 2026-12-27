import { existsSync, type FSWatcher, readFileSync, rmSync, watch } from 'node:fs';
import { readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { UpdateChannel } from '@lobechat/electron-client-ipc';
import { app as electronApp, net } from 'electron';
import semver from 'semver';

import { type ShellGlobal, shellInfo } from '@/const/shell';
import { CLI_POINTER_ABI, getCliOtaRoot, resolveBuiltinCliScript } from '@/modules/cliEmbedding';
import { coerceStoredUpdateChannel, UPDATE_CHANNEL } from '@/modules/updater/configs';
import { createLogger } from '@/utils/logger';

import type { App } from '../../App';
import {
  FEED_BASE_URL,
  fetchSignedManifest,
  type OtaChannel,
  otaChannelOf,
  type OtaFetch,
  SkipCheck,
} from '../ota/feed';
import { type OtaPointer, readPointer, writePointer } from '../ota/pointer';
import { isInRollout } from '../ota/rollout';
import { OtaCheckScheduler } from '../ota/scheduler';
import {
  CLI_HOST_API,
  type CliCompatibility,
  cliManifestSchema,
  incompatibilityOf,
} from './manifest';
import { CliStore } from './store';

const logger = createLogger('core:CliUpdateManager');

const FETCH_TIMEOUT = 60_000;
const DOWNLOAD_TIMEOUT = 5 * 60 * 1000;
const CHECK_INTERVAL = 60 * 60 * 1000;
const FIRST_CHECK_DELAY = 30_000;
/** CLI releases land several times a day; stable takes at most one of them a day. */
const STABLE_CHECK_GAP = 24 * 60 * 60 * 1000;
const LOAD_FAILURES_DIR = 'failed';
export const CLI_CHECK_REQUEST = 'check-request';
export const CLI_LAST_CHECK = 'last-check.json';

type Options = {
  builtinScript?: string;
  compatibility?: CliCompatibility;
  fetchImpl?: OtaFetch;
  otaRoot?: string;
  shell?: ShellGlobal;
};

const readVersion = (packageJson: string): string | null => {
  try {
    const { version } = JSON.parse(readFileSync(packageJson, 'utf8'));
    return typeof version === 'string' && semver.valid(version) ? version : null;
  } catch {
    return null;
  }
};

/**
 * The `cli` OTA component: keeps the embedded `lh` on the newest CLI release, independently
 * of the app. A new version is installed into its own dir and takes effect on the next CLI
 * call through one pointer write; the app never restarts for it. It runs on every channel,
 * including macOS stable (whose core takes full updates only), since a CLI update changes
 * neither the app's code nor its version.
 */
export class CliUpdateManager {
  private readonly app: App;
  private readonly shell: ShellGlobal | undefined;
  private readonly fetchImpl: OtaFetch;
  private readonly otaRoot: string;
  private readonly store: CliStore;
  private readonly builtinVersion: string | null;
  private readonly compatibility: CliCompatibility;
  private readonly disabledReasons: string[];
  private readonly scheduler = new OtaCheckScheduler(() => this.checkWhenDue(), {
    firstDelay: FIRST_CHECK_DELAY,
    interval: CHECK_INTERVAL,
  });
  private activeChannel: OtaChannel;
  private pointer: OtaPointer;
  private requestWatcher: FSWatcher | null = null;
  private checkTask: Promise<string | undefined> = Promise.resolve(undefined);
  private gcTask: Promise<void> = Promise.resolve();
  private lastCheckAt: number | null = null;
  private lastError: string | null = null;

  constructor(app: App, options: Options = {}) {
    this.app = app;
    this.shell = options.shell ?? shellInfo;
    this.fetchImpl =
      options.fetchImpl ??
      ((url, init) => net.fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT), ...init }));
    this.otaRoot = options.otaRoot ?? getCliOtaRoot();
    this.store = new CliStore(this.otaRoot, (url, init) =>
      this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT) }),
    );
    const builtinScript = options.builtinScript ?? resolveBuiltinCliScript();
    this.builtinVersion = readVersion(
      path.join(path.dirname(path.dirname(builtinScript)), 'package.json'),
    );
    this.compatibility = options.compatibility ?? {
      hostApi: CLI_HOST_API,
      node: process.versions.node,
    };
    this.activeChannel = otaChannelOf(
      coerceStoredUpdateChannel(this.app.storeManager.get('updateChannel') ?? UPDATE_CHANNEL),
    );
    this.pointer = readPointer(this.otaRoot, CLI_POINTER_ABI);
    this.disabledReasons = [
      !this.shell && 'missing-shell',
      this.shell && !this.shell.publicKey && 'missing-public-key',
      !FEED_BASE_URL && 'missing-server-url',
      !this.builtinVersion && 'missing-builtin-cli',
    ].filter((reason): reason is string => typeof reason === 'string');
  }

  get enabled() {
    return this.disabledReasons.length === 0;
  }

  /** The CLI version a new `lh` call runs. */
  get activeVersion() {
    return this.pointer.current ?? this.builtinVersion;
  }

  /** Scheduled and requested checks queue behind this, so they see the reconciled pointer. */
  initialize = () => {
    const boot = this.boot();
    this.checkTask = boot.then(() => undefined);
    return boot;
  };

  private async boot() {
    logger.info('CLI OTA configuration', {
      builtin: this.builtinVersion,
      channel: this.activeChannel,
      disabledReasons: this.disabledReasons,
      enabled: this.enabled,
    });
    if (!this.enabled) return;
    rmSync(path.join(this.otaRoot, 'staging'), { force: true, recursive: true });
    const failed = await this.collectLoadFailures();
    // The check that installed it must not hold back the one that finds its fix.
    if (failed.length) rmSync(path.join(this.otaRoot, CLI_LAST_CHECK), { force: true });
    this.pointer = await this.reconcilePointer({
      ...this.pointer,
      blacklist: [...new Set([...this.pointer.blacklist, ...failed])],
      channel: this.activeChannel,
    });
    writePointer(this.otaRoot, this.pointer);
    logger.info('CLI OTA boot state', this.pointer);
    this.gc();
  }

  startScheduledChecks = () => {
    if (!this.enabled || this.scheduler.started) return;
    this.scheduler.start();
    this.watchCheckRequests();
  };

  stop = () => {
    this.scheduler.stop();
    this.requestWatcher?.close();
    this.requestWatcher = null;
  };

  switchChannel = (channel: UpdateChannel) => {
    const next = otaChannelOf(channel);
    if (next === this.activeChannel) return;
    logger.info('CLI OTA channel changed', { from: this.activeChannel, to: next });
    this.activeChannel = next;
    if (!this.enabled) return;
    // Keep the installed CLI: the next check on the new channel only moves forward from it.
    this.savePointer({ channel: next });
    if (this.scheduler.started) this.scheduler.start();
  };

  getStatus = () => ({
    active: this.activeVersion,
    builtin: this.builtinVersion,
    channel: this.activeChannel,
    current: this.pointer.current,
    disabledReasons: this.disabledReasons,
    enabled: this.enabled,
    lastCheckAt: this.lastCheckAt,
    lastError: this.lastError,
  });

  checkForUpdates = () => {
    this.checkTask = this.checkTask.catch(() => undefined).then(() => this.runCheck());
    return this.checkTask;
  };

  /**
   * Scheduled checks (launch, hourly, back online) skip on stable while the last one is recent.
   * A failed check does not count, nor does one whose release failed to load here, so the fix for
   * it is picked up within the hour.
   * `lh update` calls `checkForUpdates` directly, so it is never held back.
   */
  private checkWhenDue() {
    const held =
      this.activeChannel === 'stable' &&
      this.checkedWithin(STABLE_CHECK_GAP) &&
      !existsSync(path.join(this.otaRoot, LOAD_FAILURES_DIR));
    if (!held) void this.checkForUpdates();
  }

  /** Read from disk, so the gap also holds across app restarts. */
  private checkedWithin(gap: number) {
    try {
      const last = JSON.parse(readFileSync(path.join(this.otaRoot, CLI_LAST_CHECK), 'utf8'));
      const elapsed = Date.now() - last.at;
      const settled = last.outcome !== 'failed' && last.outcome !== 'blacklisted';
      return settled && elapsed >= 0 && elapsed < gap;
    } catch {
      return false;
    }
  }

  private async runCheck(): Promise<string | undefined> {
    if (!this.enabled) return;
    this.lastCheckAt = Date.now();
    let outcome = 'skipped';
    let version: string | undefined;
    try {
      // Pick up bundles the entry reported as unloadable since boot.
      const failed = await this.collectLoadFailures();
      if (failed.length) this.blacklist(failed);
      const remote = await fetchSignedManifest({
        fetchImpl: this.fetchImpl,
        publicKey: this.shell!.publicKey,
        schema: cliManifestSchema,
        url: `${FEED_BASE_URL}/${this.activeChannel}/cli/host-${this.compatibility.hostApi}/latest.json`,
      });
      version = remote.version;
      if (remote.channel !== this.activeChannel) throw new Error('Manifest channel mismatch');
      const incompatible = incompatibilityOf(remote, this.compatibility);
      if (incompatible) throw new SkipCheck(`incompatible-${incompatible}`);
      if (!semver.gt(version, this.activeVersion!)) throw new SkipCheck('up-to-date');
      if (this.pointer.blacklist.includes(version)) throw new SkipCheck('blacklisted');
      if (!isInRollout(electronApp.getPath('userData'), `cli:${version}`, remote.rollout))
        throw new SkipCheck('rollout-excluded');

      await this.gcTask;
      const { bytes } = await this.store.install(remote);
      this.savePointer({ current: version, previous: this.pointer.current });
      logger.info('CLI OTA installed', { bytes, version });
      this.lastError = null;
      outcome = 'updated';
      this.gc();
    } catch (error) {
      if (error instanceof SkipCheck) {
        outcome = error.message;
      } else {
        outcome = 'failed';
        this.lastError = error instanceof Error ? error.message : String(error);
        logger.error('CLI OTA check failed:', error);
      }
    } finally {
      logger.info('CLI OTA check finished', { channel: this.activeChannel, outcome, version });
      await this.writeLastCheck(outcome, version);
    }
    return outcome;
  }

  /**
   * A pointer is only kept while it still beats the bundled CLI: after an app update ships a
   * newer bundled CLI, or once its version is blacklisted, missing or no longer compatible
   * with this host, calls go back to the bundled one (or the previous OTA version).
   */
  private async reconcilePointer(pointer: OtaPointer): Promise<OtaPointer> {
    const usable = async (version: string | null) => {
      if (!version || pointer.blacklist.includes(version)) return false;
      if (this.builtinVersion && !semver.gt(version, this.builtinVersion)) return false;
      const manifest = await this.store.readManifest(version);
      return (
        !!manifest &&
        incompatibilityOf(manifest, this.compatibility) === null &&
        existsSync(path.join(this.store.dirOf(version), 'dist', 'index.js'))
      );
    };
    if (await usable(pointer.current)) return pointer;
    if (await usable(pointer.previous))
      return { ...pointer, current: pointer.previous, previous: null };
    return { ...pointer, current: null, previous: null };
  }

  private blacklist(versions: string[]) {
    const blacklist = [...new Set([...this.pointer.blacklist, ...versions])];
    let { current, previous } = this.pointer;
    if (current && blacklist.includes(current)) {
      current = previous && !blacklist.includes(previous) ? previous : null;
      previous = null;
    }
    logger.warn('CLI OTA blacklisted versions that failed to load', { versions });
    this.savePointer({ blacklist, current, previous });
  }

  /** Versions the entry could not load; each report is consumed once. */
  private async collectLoadFailures(): Promise<string[]> {
    const dir = path.join(this.otaRoot, LOAD_FAILURES_DIR);
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch {
      return [];
    }
    await rm(dir, { force: true, recursive: true });
    return names.filter((name) => semver.valid(name));
  }

  /**
   * `lh update` in an embedded CLI asks for a check by touching `check-request`, then waits
   * for `last-check.json`. A watcher error only loses the on-demand path; scheduled checks
   * keep running.
   */
  private watchCheckRequests() {
    try {
      this.requestWatcher = watch(this.otaRoot, (_event, filename) => {
        if (filename !== CLI_CHECK_REQUEST) return;
        if (!existsSync(path.join(this.otaRoot, CLI_CHECK_REQUEST))) return;
        rmSync(path.join(this.otaRoot, CLI_CHECK_REQUEST), { force: true });
        logger.info('CLI OTA check requested by the CLI');
        void this.checkForUpdates();
      });
      this.requestWatcher.on('error', (error) => {
        logger.warn('CLI OTA check-request watcher failed:', error);
        this.requestWatcher?.close();
        this.requestWatcher = null;
      });
      this.requestWatcher.unref?.();
    } catch (error) {
      logger.warn('CLI OTA check-request watcher unavailable:', error);
    }
  }

  private async writeLastCheck(outcome: string, remoteVersion?: string) {
    try {
      await writeFile(
        path.join(this.otaRoot, CLI_LAST_CHECK),
        JSON.stringify({
          active: this.activeVersion,
          at: Date.now(),
          error: outcome === 'failed' ? this.lastError : undefined,
          outcome,
          remoteVersion,
        }),
      );
    } catch (error) {
      logger.warn('CLI OTA last-check write failed:', error);
    }
  }

  private savePointer(patch: Partial<OtaPointer>) {
    this.pointer = { ...this.pointer, ...patch };
    writePointer(this.otaRoot, this.pointer);
  }

  private gc() {
    const keep = [this.pointer.current, this.pointer.previous].filter((v): v is string => !!v);
    this.gcTask = this.gcTask
      .then(() => this.store.gc(keep))
      .catch((error) => logger.warn('CLI OTA gc failed:', error));
  }
}
