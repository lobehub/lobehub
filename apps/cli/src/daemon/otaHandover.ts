import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { buildDaemonArgs, type DaemonArgOptions } from '../commands/connect/daemonArgs';
import { cliVersion } from '../pkg';
import { desktopCliOtaRoot } from '../utils/desktopCliOta';
import type { CliMaintenance } from './maintenance';
import { isProcessAlive, spawnDaemon, writePid } from './manager';

/** How often the daemon looks at the desktop's cli pointer and entry. */
const CHECK_INTERVAL_MS = 60_000;
/** How long the next daemon gets, once started, to take over the gateway connection. */
const TAKEOVER_TIMEOUT_MS = 90_000;

const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/;

export interface OtaHandoverOptions {
  /** Stops a daemon that started but never took over and gives the pid file back to this one. */
  abandon: (pid: number | undefined) => Promise<void>;
  currentVersion: string;
  /** The desktop's OTA entry this daemon runs through; a new call through it picks the version. */
  entry: string;
  executable: string;
  intervalMs?: number;
  isConnected: () => boolean;
  /** Nothing in this process that a takeover would cut: shells, terminals, tunnels, agent runs. */
  isIdle: () => boolean;
  /** Holds new requests off while the next daemon starts; false when one is in flight. */
  lock: () => boolean;
  log: (message: string) => void;
  otaRoot: string;
  /** The version a new call through the entry runs. */
  readVersion?: () => Promise<string | undefined>;
  /** Starts the next daemon through the entry and resolves with its pid after its preflight. */
  startDaemon: () => Promise<number>;
  takeoverTimeoutMs?: number;
  unlock: () => void;
}

/**
 * Moves a desktop-embedded `lh connect --daemon` onto the CLI version the desktop installed.
 *
 * Only when the connection is idle, the daemon starts the next one through the OTA entry. That
 * one connects with the same connection id, the gateway closes this socket as `replaced`, and
 * this process exits from its `replaced` handler. If the next daemon fails to start or does not
 * take over in time, it is stopped, this one keeps the connection, and that version is skipped.
 */
export class OtaHandover {
  private timer?: NodeJS.Timeout;
  private stamp?: string;
  private pending?: string;
  private readonly failed = new Set<string>();
  private switching = false;

  constructor(private readonly options: OtaHandoverOptions) {}

  /** True once this daemon started its successor: the `replaced` close that follows is expected. */
  get inHandover() {
    return this.switching;
  }

  start() {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.switching) return;
    const { currentVersion, isConnected, isIdle, log } = this.options;
    try {
      // The pointer moves on an OTA install or rollback; the entry is rewritten on each desktop
      // launch, which can change the bundled CLI it falls back to.
      const stamp = await this.readStamp();
      if (stamp !== this.stamp) {
        this.stamp = stamp;
        const next = await this.readVersion();
        this.pending = next && next !== currentVersion && !this.failed.has(next) ? next : undefined;
        if (this.pending)
          log(`CLI ${this.pending} is installed; this connection switches to it once idle.`);
      }
      if (!this.pending || !isConnected() || !isIdle()) return;
      await this.handover(this.pending);
    } catch (error) {
      log(`CLI update check failed: ${(error as Error).message}`);
    }
  }

  private async handover(version: string) {
    const { abandon, currentVersion, lock, log, startDaemon, unlock } = this.options;
    if (!lock()) return;
    this.switching = true;
    log(`Switching this connection from CLI ${currentVersion} to ${version}.`);
    let pid: number | undefined;
    try {
      pid = await startDaemon();
      // The gateway's `replaced` close ends this process before the wait is over.
      await delay(this.options.takeoverTimeoutMs ?? TAKEOVER_TIMEOUT_MS, undefined, {
        ref: false,
      });
      throw new Error('the gateway connection was not taken over in time');
    } catch (error) {
      this.failed.add(version);
      this.pending = undefined;
      await abandon(pid).catch((abandonError) =>
        log(`Could not stop the CLI ${version} daemon: ${(abandonError as Error).message}`),
      );
      this.switching = false;
      unlock();
      log(
        `Kept CLI ${currentVersion}; switching to ${version} failed: ${(error as Error).message}`,
      );
    }
  }

  private async readStamp() {
    const mtime = async (file: string) => (await stat(file).catch(() => undefined))?.mtimeMs ?? 0;
    const pointer = await mtime(path.join(this.options.otaRoot, 'pointer.json'));
    return `${pointer}:${await mtime(this.options.entry)}`;
  }

  private async readVersion() {
    if (this.options.readVersion) return this.options.readVersion();
    const { stdout } = await promisify(execFile)(
      this.options.executable,
      [this.options.entry, '--version'],
      { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 30_000 },
    );
    const version = stdout.trim();
    return VERSION.test(version) ? version : undefined;
  }
}

/** The entry file the desktop writes into its cli OTA root; every embedded `lh` call runs it. */
const OTA_ENTRY_FILE = 'entry.mjs';

const samePath = (a: string, b: string) => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

interface HandoverConnection {
  readonly activeTunnelCount: number;
  readonly connectionStatus: string;
}

/**
 * Starts the handover for this `lh connect` when it is a detached daemon run through the
 * desktop's OTA entry. A service or managed device is restarted by its own manager instead.
 */
export const createDesktopOtaHandover = ({
  client,
  countActiveTasks,
  log,
  maintenance,
  options,
  terminals,
  workspaceClients,
}: {
  client: HandoverConnection;
  countActiveTasks: () => number;
  log: (message: string) => void;
  maintenance: Pick<CliMaintenance, 'tryLock' | 'unlock'>;
  options: DaemonArgOptions & { daemonChild?: boolean; serviceChild?: boolean };
  terminals: { readonly liveCount: number };
  workspaceClients: () => HandoverConnection[];
}): OtaHandover | undefined => {
  const otaRoot = desktopCliOtaRoot();
  const entry = process.argv[1];
  const supported =
    !!options.daemonChild &&
    !options.serviceChild &&
    !options.managed &&
    process.env.LOBEHUB_CONNECT_SERVICE !== '1';
  if (!supported || !otaRoot || !entry || !samePath(entry, path.join(otaRoot, OTA_ENTRY_FILE)))
    return;
  const handover = new OtaHandover({
    abandon: async (pid) => {
      if (pid !== undefined && isProcessAlive(pid)) {
        process.kill(pid, 'SIGTERM');
        for (let i = 0; i < 100 && isProcessAlive(pid); i++) await delay(100);
      }
      // The next daemon wrote its pid on start and removes it when it stops.
      writePid(process.pid);
    },
    currentVersion: cliVersion,
    entry,
    executable: process.execPath,
    isConnected: () => client.connectionStatus === 'connected',
    isIdle: () =>
      countActiveTasks() === 0 &&
      terminals.liveCount === 0 &&
      [client, ...workspaceClients()].every((connection) => connection.activeTunnelCount === 0),
    lock: () => maintenance.tryLock(),
    log,
    otaRoot,
    startDaemon: () => spawnDaemon(buildDaemonArgs(options)),
    unlock: () => maintenance.unlock(),
  });
  handover.start();
  return handover;
};
