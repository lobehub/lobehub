import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import semver from 'semver';

import { fetchLatestVersion, isNewerVersion } from '../commands/update';
import { CLI_BIN_NAMES, resolveCliDirName } from '../constants/identity';
import { cliPackageName, cliVersion } from '../pkg';
import { CONNECT_RETRYABLE_EXIT_CODE } from '../service/connect';
import type { WorkQueue } from './workQueue';

const execFileAsync = promisify(execFile);

/** Env guard preventing recursive re-exec if a staged overlay ever reports an unexpected version. */
export const MANAGED_CLI_REEXEC_ENV = 'LOBEHUB_MANAGED_CLI_REEXEC';
/** Base runner image CLI version passed across re-exec so rollbacks can return to base with zero download. */
export const MANAGED_CLI_BASE_VERSION_ENV = 'LOBEHUB_MANAGED_CLI_BASE_VERSION';
/** Set to `0` to disable background self-updates on managed cloud devices. */
export const MANAGED_CLI_AUTO_UPDATE_ENV = 'LOBEHUB_MANAGED_CLI_AUTO_UPDATE';
/** Optional explicit target version (cluster/env pin) for managed cloud devices. Supports rollbacks. */
export const MANAGED_CLI_TARGET_VERSION_ENV = 'LOBEHUB_MANAGED_CLI_TARGET_VERSION';
/** Optional npm dist-tag for managed cloud devices (defaults to `latest`, e.g. `cloud`). */
export const MANAGED_CLI_DIST_TAG_ENV = 'LOBEHUB_MANAGED_CLI_DIST_TAG';

const INITIAL_CHECK_DELAY_MS = 15_000;
const CHECK_INTERVAL_MS = 30 * 60_000;
const HANDOVER_RETRY_MS = 30_000;
const INSTALL_TIMEOUT_MS = 180_000;
const VERSION_CHECK_TIMEOUT_MS = 30_000;

/** Strict semver token safe to pass as a directory name and npm version specifier. */
const SAFE_SEMVER_RE = /^\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?$/;
/** Safe npm dist-tag token (e.g. `latest`, `cloud`, `canary-1`). */
const SAFE_DIST_TAG_RE = /^[\da-zA-Z][\da-zA-Z._-]{0,63}$/;

export interface ManagedCliPointer {
  entry: string;
  /** When true, startup handoff honors this version even if it is older than the base runner image. */
  pinned?: boolean;
  updatedAt?: string;
  version: string;
}

export interface ManagedOverlayConfig {
  binDir: string;
  binNames: string[];
  /** Persist `pinned: true` in pointer.json so rollbacks below the base image survive restart. */
  pinned?: boolean;
  pointerPath: string;
  prefixDir: string;
  version: string;
  versionsDir: string;
}

export interface ManagedTargetVersion {
  pinned: boolean;
  source: 'env' | 'registry' | 'server';
  version: string;
}

export const managedCliRoot = (): string =>
  path.join(os.homedir(), resolveCliDirName(), 'managed-cli');

export const managedCliPointerPath = (): string => path.join(managedCliRoot(), 'pointer.json');

export const managedCliBinDir = (): string => path.join(managedCliRoot(), 'bin');

export const managedCliVersionsDir = (): string => path.join(managedCliRoot(), 'versions');

export const isSafeManagedCliVersion = (version: string): boolean =>
  SAFE_SEMVER_RE.test(version) && semver.valid(version) !== null;

export const managedCliDistTag = (env: NodeJS.ProcessEnv = process.env): string => {
  const raw = env[MANAGED_CLI_DIST_TAG_ENV]?.trim();
  return raw && SAFE_DIST_TAG_RE.test(raw) ? raw : 'latest';
};

export const managedCliBaseVersion = (env: NodeJS.ProcessEnv = process.env): string | undefined => {
  const raw = env[MANAGED_CLI_BASE_VERSION_ENV]?.trim();
  return raw && isSafeManagedCliVersion(raw) ? raw : undefined;
};

/** Resolves an explicit server/env pinned CLI target version, if configured and valid semver. */
export const readPinnedManagedTargetVersion = (
  serverTargetVersion?: string,
  env: NodeJS.ProcessEnv = process.env,
): ManagedTargetVersion | undefined => {
  const fromServer = serverTargetVersion?.trim();
  if (fromServer && isSafeManagedCliVersion(fromServer)) {
    return { pinned: true, source: 'server', version: fromServer };
  }
  const fromEnv = env[MANAGED_CLI_TARGET_VERSION_ENV]?.trim();
  if (fromEnv && isSafeManagedCliVersion(fromEnv)) {
    return { pinned: true, source: 'env', version: fromEnv };
  }
  return undefined;
};

export const managedCliVersionPrefixDir = (version: string): string => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  return path.join(managedCliVersionsDir(), version);
};

export const managedCliEntryPath = (
  version: string,
  packageName: string = cliPackageName,
): string =>
  path.join(
    managedCliVersionPrefixDir(version),
    'node_modules',
    ...packageName.split('/'),
    'dist',
    'index.js',
  );

export const buildManagedOverlayConfig = (
  version: string,
  options: { pinned?: boolean } = {},
): ManagedOverlayConfig => ({
  binDir: managedCliBinDir(),
  binNames: [...CLI_BIN_NAMES],
  ...(options.pinned ? { pinned: true } : {}),
  pointerPath: managedCliPointerPath(),
  prefixDir: managedCliVersionPrefixDir(version),
  version,
  versionsDir: managedCliVersionsDir(),
});

export const buildManagedInstallCommand = (
  version: string,
  prefixDir: string,
  packageName: string = cliPackageName,
): { args: string[]; command: string } => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  return {
    args: [
      'install',
      '--prefix',
      prefixDir,
      '--no-fund',
      '--no-audit',
      '--ignore-scripts',
      `${packageName}@${version}`,
    ],
    command: 'npm',
  };
};

const isPathStrictlyInside = (target: string, parentDir: string): boolean => {
  const rel = path.relative(parentDir, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

const safeRealpath = (filePath: string): string => {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
};

export const prependPathDir = (dir: string, currentPath: string | undefined): string => {
  const entries = (currentPath ?? '').split(path.delimiter).filter(Boolean);
  const filtered = entries.filter((entry) => entry !== dir);
  return [dir, ...filtered].join(path.delimiter);
};

/** Reads and validates the persisted managed-CLI overlay pointer, if any. */
export const readManagedCliPointer = async (
  pointerPath = managedCliPointerPath(),
  versionsDir = managedCliVersionsDir(),
): Promise<ManagedCliPointer | undefined> => {
  let raw: string;
  try {
    raw = await readFile(pointerPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const { entry, pinned, updatedAt, version } = parsed as Partial<ManagedCliPointer>;
  if (typeof version !== 'string' || typeof entry !== 'string') return undefined;
  if (!isSafeManagedCliVersion(version)) return undefined;
  if (!path.isAbsolute(entry)) return undefined;

  const resolvedVersions = safeRealpath(versionsDir);
  const resolvedEntry = safeRealpath(entry);
  if (!isPathStrictlyInside(resolvedEntry, resolvedVersions)) return undefined;

  return {
    entry: resolvedEntry,
    ...(pinned === true ? { pinned: true } : {}),
    updatedAt,
    version,
  };
};

const isRunningFromManagedOverlay = (
  entryArg = process.argv[1],
  versionsDir = managedCliVersionsDir(),
): boolean => {
  if (!entryArg) return false;
  return isPathStrictlyInside(safeRealpath(entryArg), safeRealpath(versionsDir));
};

/** Clears `pointer.json` and `bin/*` symlinks so the next start boots directly on the base image. */
export const retireManagedCliOverlay = async (
  pointerPath = managedCliPointerPath(),
  binDir = managedCliBinDir(),
): Promise<void> => {
  await rm(pointerPath, { force: true }).catch(() => undefined);
  for (const name of CLI_BIN_NAMES) {
    await rm(path.join(binDir, name), { force: true }).catch(() => undefined);
  }
};

/**
 * Atomically points `bin/{lh,lobe,lobehub}` and `pointer.json` at an installed overlay entry,
 * pruning older overlay versions while retaining the previous active version for rollback safety.
 */
export const activateManagedCliOverlay = async (
  overlay: ManagedOverlayConfig,
  entry: string,
): Promise<void> => {
  const previous = await readManagedCliPointer(overlay.pointerPath, overlay.versionsDir);
  await chmod(entry, 0o755).catch(() => undefined);
  await mkdir(overlay.binDir, { mode: 0o755, recursive: true });
  for (const binName of overlay.binNames) {
    const tmpLink = path.join(overlay.binDir, `.${binName}.${process.pid}.tmp`);
    const targetLink = path.join(overlay.binDir, binName);
    await rm(tmpLink, { force: true });
    await symlink(entry, tmpLink);
    await rename(tmpLink, targetLink);
  }

  const pointer: ManagedCliPointer = {
    entry,
    ...(overlay.pinned ? { pinned: true } : {}),
    updatedAt: new Date().toISOString(),
    version: overlay.version,
  };
  const tmpPointer = `${overlay.pointerPath}.${process.pid}.tmp`;
  await mkdir(path.dirname(overlay.pointerPath), { mode: 0o755, recursive: true });
  await writeFile(tmpPointer, JSON.stringify(pointer, null, 2), { mode: 0o644 });
  await rename(tmpPointer, overlay.pointerPath);

  // Keep the newly activated version and at most the immediately preceding version.
  const keep = new Set<string>([overlay.version]);
  if (previous?.version) keep.add(previous.version);
  try {
    const entries = await readdir(overlay.versionsDir);
    await Promise.all(
      entries
        .filter((name) => !keep.has(name))
        .map((name) =>
          rm(path.join(overlay.versionsDir, name), { force: true, recursive: true }).catch(
            () => undefined,
          ),
        ),
    );
  } catch {
    // Best-effort cleanup.
  }
};

/**
 * Installs `version` into the user-writable managed overlay under `$HOME/.lobehub/managed-cli`,
 * verifies `--version` matches, and atomically activates it. Reuses an already-verified local
 * version directory (e.g. instant rollback to the retained previous version) without downloading.
 */
export const installManagedCliVersion = async (
  version: string,
  options: {
    executable?: string;
    packageName?: string;
    pinned?: boolean;
  } = {},
): Promise<string> => {
  if (!isSafeManagedCliVersion(version)) {
    throw new Error(`Invalid managed CLI version: ${version}`);
  }
  const executable = options.executable ?? process.execPath;
  const packageName = options.packageName ?? cliPackageName;
  const overlay = buildManagedOverlayConfig(version, { pinned: options.pinned });
  const entry = managedCliEntryPath(version, packageName);

  const verifyEntry = async (candidateEntry: string): Promise<boolean> => {
    if (!existsSync(candidateEntry)) return false;
    try {
      const { stdout } = await execFileAsync(executable, [candidateEntry, '--version'], {
        timeout: VERSION_CHECK_TIMEOUT_MS,
      });
      return stdout.trim() === version;
    } catch {
      return false;
    }
  };

  if (!(await verifyEntry(entry))) {
    await mkdir(overlay.versionsDir, { mode: 0o755, recursive: true });
    const stagingDir = path.join(overlay.versionsDir, `.staging-${version}-${process.pid}`);
    await rm(stagingDir, { force: true, recursive: true });
    await mkdir(stagingDir, { mode: 0o755, recursive: true });
    try {
      const installCmd = buildManagedInstallCommand(version, stagingDir, packageName);
      await new Promise<void>((resolve, reject) => {
        const child = spawn(installCmd.command, installCmd.args, {
          stdio: 'pipe',
          timeout: INSTALL_TIMEOUT_MS,
        });
        let stderr = '';
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderr.length < 4096) stderr += chunk.toString('utf8');
        });
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (code === 0) resolve();
          else {
            reject(
              new Error(
                `Managed CLI install failed (${signal ?? code})${stderr.trim() ? `: ${stderr.trim()}` : ''}`,
              ),
            );
          }
        });
      });

      const stagedEntry = path.join(
        stagingDir,
        'node_modules',
        ...packageName.split('/'),
        'dist',
        'index.js',
      );
      if (!(await verifyEntry(stagedEntry))) {
        throw new Error(`Installed managed CLI did not report expected version ${version}.`);
      }

      await rm(overlay.prefixDir, { force: true, recursive: true });
      await rename(stagingDir, overlay.prefixDir);
    } catch (error) {
      await rm(stagingDir, { force: true, recursive: true }).catch(() => undefined);
      throw error;
    }
  }

  await activateManagedCliOverlay(overlay, entry);
  return entry;
};

export interface ManagedOverlayHandoffResult {
  exitCode: number | null;
  handedOff: boolean;
  signal: NodeJS.Signals | null;
}

/**
 * Hands off `lh connect --managed` to a user-space CLI overlay in `$HOME/.lobehub/managed-cli`
 * before opening the gateway connection (whenever the overlay is newer than the base image, or
 * explicitly pinned for fleet rollback). When already running from the overlay, prepends its `bin`
 * directory to `process.env.PATH` so child agents and terminals resolve the active `lh`.
 * When the base image has caught up to or surpassed an unpinned overlay, retires the stale pointer.
 */
export const maybeExecManagedCliOverlay = async (
  options: {
    argv?: string[];
    binDir?: string;
    currentVersion?: string;
    env?: NodeJS.ProcessEnv;
    executable?: string;
    log?: (message: string) => void;
    pointerPath?: string;
    versionsDir?: string;
  } = {},
): Promise<ManagedOverlayHandoffResult> => {
  if (process.platform === 'win32') return { exitCode: null, handedOff: false, signal: null };

  const currentVersion = options.currentVersion ?? cliVersion;
  const env = options.env ?? process.env;
  const argv = options.argv ?? process.argv;
  const executable = options.executable ?? process.execPath;
  const pointerPath = options.pointerPath ?? managedCliPointerPath();
  const versionsDir = options.versionsDir ?? managedCliVersionsDir();
  const binDir = options.binDir ?? managedCliBinDir();
  const log = options.log;

  if (isRunningFromManagedOverlay(argv[1], versionsDir)) {
    if (existsSync(binDir)) {
      env.PATH = prependPathDir(binDir, env.PATH);
    }
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (!existsSync(pointerPath)) return { exitCode: null, handedOff: false, signal: null };

  const pointer = await readManagedCliPointer(pointerPath, versionsDir);
  if (!pointer) return { exitCode: null, handedOff: false, signal: null };

  if (pointer.version === currentVersion) {
    // Base runner image already matches the overlay version; retire redundant overlay activation.
    await retireManagedCliOverlay(pointerPath, binDir);
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (!pointer.pinned && !isNewerVersion(pointer.version, currentVersion)) {
    // Base runner image is newer than an unpinned overlay; retire the stale overlay activation
    // so neither this process nor child shells downgrade to an older overlay binary.
    await retireManagedCliOverlay(pointerPath, binDir);
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (env[MANAGED_CLI_REEXEC_ENV] === '1') {
    log?.(
      `Skipping managed CLI re-exec to ${pointer.version} (re-exec guard already set); continuing on ${currentVersion}.`,
    );
    return { exitCode: null, handedOff: false, signal: null };
  }

  if (!existsSync(pointer.entry)) {
    log?.(
      `Managed CLI overlay entry missing for ${pointer.version}; continuing on ${currentVersion}.`,
    );
    return { exitCode: null, handedOff: false, signal: null };
  }

  log?.(`Handing off managed CLI from ${currentVersion} to ${pointer.version}.`);

  return await new Promise<ManagedOverlayHandoffResult>((resolve) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...env,
      [MANAGED_CLI_BASE_VERSION_ENV]: currentVersion,
      [MANAGED_CLI_REEXEC_ENV]: '1',
      ...(existsSync(binDir) ? { PATH: prependPathDir(binDir, env.PATH) } : {}),
    };
    const child = spawn(executable, [pointer.entry, ...argv.slice(2)], {
      env: childEnv,
      stdio: 'inherit',
    });

    const forwardSigint = () => child.kill('SIGINT');
    const forwardSigterm = () => child.kill('SIGTERM');
    process.on('SIGINT', forwardSigint);
    process.on('SIGTERM', forwardSigterm);

    const detach = () => {
      process.off('SIGINT', forwardSigint);
      process.off('SIGTERM', forwardSigterm);
    };

    child.once('error', (err) => {
      detach();
      log?.(
        `Failed to launch managed CLI overlay ${pointer.version}: ${err.message}; continuing on ${currentVersion}.`,
      );
      resolve({ exitCode: null, handedOff: false, signal: null });
    });

    child.once('exit', (code, signal) => {
      detach();
      resolve({ exitCode: code, handedOff: true, signal });
    });
  });
};

export interface ManagedCliAutoUpdaterOptions {
  /** Base runner image CLI version (when running from an overlay); enables zero-download rollback to base. */
  baseVersion?: string;
  checkIntervalMs?: number;
  currentVersion: string;
  distTag?: string;
  env?: NodeJS.ProcessEnv;
  fetchLatest?: (distTag: string) => Promise<string>;
  /** Reads the latest server-supplied `targetCliVersion` from `/api/device/managed/token`. */
  getServerTargetVersion?: () => string | undefined;
  handoverRetryMs?: number;
  initialDelayMs?: number;
  installVersion?: (version: string, options: { pinned?: boolean }) => Promise<string>;
  isConnected: () => boolean;
  log: (message: string) => void;
  retireOverlay?: () => Promise<void>;
  shutdown: (exitCode: number) => Promise<void>;
  work: Pick<WorkQueue, 'closed' | 'open' | 'running' | 'tryClose'>;
}

/**
 * Reconciles a managed cloud device's CLI toward the desired target version:
 *   1. Server-directed `targetCliVersion` from `/api/device/managed/token` (fleet pinning / rollback)
 *   2. Environment `LOBEHUB_MANAGED_CLI_TARGET_VERSION` (cluster-level pin)
 *   3. npm dist-tag (`LOBEHUB_MANAGED_CLI_DIST_TAG`, default `latest`)
 *
 * Supports both upgrades and rollbacks (`target !== current`). Stages overlays in the background
 * under `$HOME/.lobehub/managed-cli` and exits cleanly once idle so `rc-kube` restarts `device-agent`.
 */
export class ManagedCliAutoUpdater {
  private initialTimer?: NodeJS.Timeout;
  private checkTimer?: NodeJS.Timeout;
  private handoverTimer?: NodeJS.Timeout;
  private stopped = false;
  private ticking = false;
  private stagedVersion?: string;
  private waitingFor = '';
  private readonly failed = new Set<string>();

  constructor(private readonly options: ManagedCliAutoUpdaterOptions) {}

  start(): void {
    if (this.stopped) return;
    this.initialTimer = setTimeout(
      () => void this.tick(),
      this.options.initialDelayMs ?? INITIAL_CHECK_DELAY_MS,
    );
    this.initialTimer.unref();

    this.checkTimer = setInterval(
      () => void this.tick(),
      this.options.checkIntervalMs ?? CHECK_INTERVAL_MS,
    );
    this.checkTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.initialTimer);
    clearInterval(this.checkTimer);
    clearTimeout(this.handoverTimer);
    this.initialTimer = undefined;
    this.checkTimer = undefined;
    this.handoverTimer = undefined;
  }

  /** Trigger an immediate reconciliation check (e.g. when a token refresh updates `targetCliVersion`). */
  notifyTargetVersionChanged(): void {
    if (this.stopped) return;
    void this.tick();
  }

  private async resolveDesiredTarget(): Promise<ManagedTargetVersion | undefined> {
    const pinned = readPinnedManagedTargetVersion(
      this.options.getServerTargetVersion?.(),
      this.options.env ?? process.env,
    );
    if (pinned) return pinned;

    const distTag = this.options.distTag ?? managedCliDistTag(this.options.env ?? process.env);
    const fetchLatest =
      this.options.fetchLatest ?? ((tag: string) => fetchLatestVersion(cliPackageName, tag));
    const version = (await fetchLatest(distTag)).trim();
    if (!isSafeManagedCliVersion(version)) return undefined;
    return { pinned: false, source: 'registry', version };
  }

  async tick(): Promise<void> {
    if (this.stopped || this.ticking || !this.options.isConnected()) return;
    if (this.options.work.closed) return;

    this.ticking = true;
    try {
      const target = await this.resolveDesiredTarget();
      if (!target) return;

      if (target.version === this.options.currentVersion) {
        this.stagedVersion = undefined;
        clearTimeout(this.handoverTimer);
        this.handoverTimer = undefined;
        return;
      }

      if (this.failed.has(target.version)) return;

      if (this.stagedVersion === target.version) {
        await this.tryHandover(target.version);
        return;
      }

      const baseVersion =
        this.options.baseVersion ?? managedCliBaseVersion(this.options.env ?? process.env);
      const isRollback = semver.lt(target.version, this.options.currentVersion);
      const direction = isRollback ? 'rollback' : 'update';

      if (baseVersion && target.version === baseVersion) {
        // Target matches the underlying base runner image: clear the overlay activation and
        // restart straight back onto the base image with zero npm download.
        this.options.log(
          `Managed CLI target ${target.version} (${target.source}) matches base image; retiring overlay for ${direction}.`,
        );
        const retireOverlay = this.options.retireOverlay ?? (() => retireManagedCliOverlay());
        await retireOverlay();
        if (this.stopped) return;

        this.stagedVersion = target.version;
        await this.tryHandover(target.version);
        return;
      }

      // Pin the pointer whenever the target is explicitly pinned or rolls back below the base image,
      // so startup handoff honors it instead of retiring it against a newer base runner image.
      const shouldPin =
        target.pinned ||
        isRollback ||
        Boolean(baseVersion && semver.lt(target.version, baseVersion));

      this.options.log(
        `Managed CLI ${direction} to ${target.version} (${target.source}, running ${this.options.currentVersion}); staging in background.`,
      );
      const installVersion =
        this.options.installVersion ??
        ((ver: string, opts: { pinned?: boolean }) => installManagedCliVersion(ver, opts));
      try {
        await installVersion(target.version, { pinned: shouldPin });
      } catch (installError) {
        this.failed.add(target.version);
        throw installError;
      }
      if (this.stopped) return;

      this.stagedVersion = target.version;
      this.options.log(
        `Managed CLI ${target.version} staged; will restart when this device becomes idle.`,
      );
      await this.tryHandover(target.version);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.log(`Managed CLI auto-update check failed: ${message}`);
    } finally {
      this.ticking = false;
    }
  }

  private async tryHandover(version: string): Promise<void> {
    if (this.stopped || !this.options.isConnected()) return;

    const running = this.options.work.running().join(', ');
    if (running && running !== this.waitingFor) {
      this.options.log(`Managed CLI ${version} waits for: ${running}.`);
    }
    this.waitingFor = running;

    if (!this.options.work.tryClose()) {
      clearTimeout(this.handoverTimer);
      this.handoverTimer = setTimeout(
        () => void this.tick(),
        this.options.handoverRetryMs ?? HANDOVER_RETRY_MS,
      );
      this.handoverTimer.unref();
      return;
    }

    clearTimeout(this.handoverTimer);
    this.handoverTimer = undefined;
    try {
      this.options.log(`Restarting managed CLI from ${this.options.currentVersion} to ${version}.`);
      await this.options.shutdown(CONNECT_RETRYABLE_EXIT_CODE);
    } catch (error) {
      this.options.work.open();
      this.failed.add(version);
      this.stagedVersion = undefined;
      const message = error instanceof Error ? error.message : String(error);
      this.options.log(`Managed CLI handover to ${version} failed: ${message}`);
    }
  }
}

export const createManagedCliAutoUpdater = ({
  client,
  getServerTargetVersion,
  log,
  managed,
  shutdown,
  work,
}: {
  client: { readonly connectionStatus: string };
  getServerTargetVersion?: () => string | undefined;
  log: (message: string) => void;
  managed: boolean;
  shutdown: (exitCode: number) => Promise<void>;
  work: WorkQueue;
}): ManagedCliAutoUpdater | undefined => {
  if (!managed || process.platform === 'win32') return undefined;
  if (process.env[MANAGED_CLI_AUTO_UPDATE_ENV] === '0') return undefined;

  const updater = new ManagedCliAutoUpdater({
    currentVersion: cliVersion,
    getServerTargetVersion,
    isConnected: () => client.connectionStatus === 'connected',
    log,
    shutdown,
    work,
  });
  updater.start();
  return updater;
};
