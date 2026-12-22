import { type ChildProcess, execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { buildDaemonArgs, type DaemonArgOptions } from '../commands/connect/daemonArgs';
import { cliVersion } from '../pkg';
import { desktopCliOtaRoot } from '../utils/desktopCliOta';
import { readStatus, spawnDaemon, writePid } from './manager';
import type { WorkQueue } from './workQueue';

/** How often the daemon looks at the desktop's cli pointer and entry. */
const CHECK_INTERVAL_MS = 60_000;
/** How long the next daemon gets, once started, to take over the gateway connection. */
const TAKEOVER_TIMEOUT_MS = 90_000;
/** How long a killed daemon may take to be gone. */
const KILL_TIMEOUT_MS = 5000;
/** How long after a failed switch the gateway can still report the takeover it began. */
const LATE_CLOSE_MS = 10_000;

const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/;

/** The next daemon, from its start until it took over or was stopped. */
export type Successor = Pick<ChildProcess, 'exitCode' | 'kill' | 'once' | 'pid' | 'signalCode'>;

const isRunning = (daemon: Successor) => daemon.exitCode === null && daemon.signalCode === null;

const exitOf = (daemon: Successor) =>
  new Promise<void>((resolve) => {
    if (isRunning(daemon)) daemon.once('exit', () => resolve());
    else resolve();
  });

export interface OtaHandoverOptions {
  currentVersion: string;
  /** The desktop's OTA entry this daemon runs through; a new call through it picks the version. */
  entry: string;
  executable: string;
  intervalMs?: number;
  isConnected: () => boolean;
  /** Whether this daemon is connected to the gateway, by what it last reported itself. */
  isDaemonConnected: (pid: number) => boolean;
  log: (message: string) => void;
  /** A switch failed and this daemon goes on: writes its status again over the next one's. */
  onKept: () => void;
  /** The next daemon has the connection and the gateway never said so: does what its close would. */
  onTakenOver: () => void;
  otaRoot: string;
  /** The version a new call through the entry runs. */
  readVersion?: () => Promise<string | undefined>;
  /** Makes this process the one `lh connect stop` and `lh logout` act on. */
  recordDaemon: (pid: number) => void;
  /** Starts the next daemon through the entry; resolves after its preflight. */
  startDaemon: (onSpawn: (successor: Successor) => void) => Promise<unknown>;
  takeoverTimeoutMs?: number;
  /** Closed while the next daemon starts, which it only can be when nothing is running. */
  work: Pick<WorkQueue, 'open' | 'running' | 'tryClose'>;
}

/**
 * Moves a desktop-embedded `lh connect --daemon` onto the CLI version the desktop installed.
 *
 * Only when the work queue is empty, the daemon starts the next one through the OTA entry. That
 * one connects with the same connection id, the gateway closes this socket as `replaced`, and
 * this process exits from its `replaced` handler. If the next daemon fails to start or does not
 * take over in time, it is killed, this one keeps the connection, and that version is skipped.
 * Until the takeover this daemon keeps the pid file, so stopping it stops both.
 */
export class OtaHandover {
  private timer?: NodeJS.Timeout;
  private stamp?: string;
  private pending?: string;
  /** The work last logged as holding the switch back. */
  private waitingFor = '';
  private readonly failed = new Set<string>();
  private stopped = false;
  private switching = false;
  /** Set until the next daemon is known to have failed. */
  private successor?: Successor;
  private keptAt?: number;

  constructor(private readonly options: OtaHandoverOptions) {}

  start() {
    this.timer = setInterval(() => void this.tick(), this.options.intervalMs ?? CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  /** This daemon is stopping, and a next one it started must not outlive it. */
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    this.successor?.kill('SIGKILL');
    this.successor = undefined;
  }

  /**
   * Who the gateway's `replaced` close is about. `successor`: the next daemon has the connection,
   * so this one is done. `failed-successor`: it got the connection but is gone or being killed, so
   * this one has to connect again. `other`: some other `lh connect`.
   */
  onReplaced(): 'failed-successor' | 'other' | 'successor' {
    if (this.successor?.pid && isRunning(this.successor)) {
      this.options.recordDaemon(this.successor.pid);
      this.successor = undefined;
      return 'successor';
    }
    const justFailed = this.keptAt !== undefined && Date.now() - this.keptAt < LATE_CLOSE_MS;
    return justFailed ? 'failed-successor' : 'other';
  }

  async tick(): Promise<void> {
    if (this.switching) return;
    const { currentVersion, isConnected, log } = this.options;
    try {
      // The pointer moves on an OTA install or rollback; the entry is rewritten on each desktop
      // launch, which can change the bundled CLI it falls back to.
      const stamp = await this.readStamp();
      if (stamp !== this.stamp) {
        const next = await this.readVersion();
        // Only now: a read that failed is tried again on the next check.
        this.stamp = stamp;
        this.pending = next && next !== currentVersion && !this.failed.has(next) ? next : undefined;
        if (this.pending)
          log(
            `CLI ${this.pending} is installed; this connection switches to it once nothing is running.`,
          );
      }
      // Stopped while the version was read: starting the next daemon now would leave it behind.
      if (this.stopped || !this.pending || !isConnected()) return;
      await this.handover(this.pending);
    } catch (error) {
      log(`CLI update check failed: ${(error as Error).message}`);
    }
  }

  private async handover(version: string) {
    const { currentVersion, isDaemonConnected, log, onKept, onTakenOver, startDaemon, work } =
      this.options;
    const waitingFor = work.running().join(', ');
    if (waitingFor && waitingFor !== this.waitingFor)
      log(`CLI ${version} waits for: ${waitingFor}.`);
    this.waitingFor = waitingFor;
    if (!work.tryClose()) return;
    this.switching = true;
    let started: Successor | undefined;
    try {
      log(`Switching this connection from CLI ${currentVersion} to ${version}.`);
      await startDaemon((successor) => {
        started = successor;
        this.successor = successor;
      });
      // The gateway's `replaced` close ends this process before the wait is over.
      await Promise.race([
        started && exitOf(started),
        delay(this.options.takeoverTimeoutMs ?? TAKEOVER_TIMEOUT_MS, undefined, { ref: false }),
      ]);
      // A connection that died unnoticed never gets its `replaced` close.
      if (started?.pid && isRunning(started) && isDaemonConnected(started.pid)) {
        onTakenOver();
        return;
      }
      throw new Error(
        started && isRunning(started)
          ? 'the gateway connection was not taken over in time'
          : 'the next daemon exited',
      );
    } catch (error) {
      this.failed.add(version);
      this.pending = undefined;
      // From here on its connection does not count; a `replaced` close makes this one reconnect.
      this.successor = undefined;
      this.keptAt = Date.now();
      if (started && isRunning(started)) {
        // Not SIGTERM: a clean stop takes seconds in which it could still take the connection.
        started.kill('SIGKILL');
        await Promise.race([exitOf(started), delay(KILL_TIMEOUT_MS, undefined, { ref: false })]);
        this.keptAt = Date.now();
      }
      this.switching = false;
      // First: if writing the status fails, the queue must not stay closed.
      work.open();
      onKept();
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

/**
 * Starts the handover for this `lh connect` when it is a detached daemon run through the
 * desktop's OTA entry. A service or managed device is restarted by its own manager instead.
 */
export const createDesktopOtaHandover = ({
  client,
  log,
  onKept,
  onTakenOver,
  options,
  work,
}: {
  client: { readonly connectionStatus: string };
  log: (message: string) => void;
  onKept: () => void;
  onTakenOver: () => void;
  options: DaemonArgOptions & { daemonChild?: boolean; serviceChild?: boolean };
  work: WorkQueue;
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
    currentVersion: cliVersion,
    entry,
    executable: process.execPath,
    isConnected: () => client.connectionStatus === 'connected',
    isDaemonConnected: (pid) => {
      const status = readStatus();
      return status?.pid === pid && status.connectionStatus === 'connected';
    },
    log,
    onKept,
    onTakenOver,
    otaRoot,
    recordDaemon: writePid,
    startDaemon: (onSpawn) => spawnDaemon(buildDaemonArgs(options), onSpawn),
    work,
  });
  handover.start();
  return handover;
};
