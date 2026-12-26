import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { daemonSocketPath } from './jsonSocket';

/** Where the daemon of one app install keeps its state. */
export const daemonFiles = (userDataDir: string) => {
  const dir = path.join(userDataDir, 'stream-host');
  return {
    connectionId: path.join(dir, 'connection-id'),
    dir,
    log: path.join(dir, 'daemon.log'),
    status: path.join(dir, 'daemon.json'),
    socket: daemonSocketPath(userDataDir),
  };
};

/**
 * The daemon's own gateway connection id, kept across restarts so a new daemon replaces the
 * socket of one that died instead of sitting beside it.
 */
export const readOrCreateConnectionId = (file: string) => {
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing) return existing;
  } catch {
    // First run.
  }
  const id = randomUUID();
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, id);
  return id;
};

/** What a running daemon records about itself. */
export interface DaemonStatus {
  pid: number;
  /** The daemon bundle it runs: inside the core it was started from. */
  script: string;
}

export const writeDaemonStatus = (file: string, status: DaemonStatus) =>
  writeFileSync(file, JSON.stringify(status));

/** The status a daemon wrote; undefined when there is none or it is unreadable. */
export const readDaemonStatus = (file: string): DaemonStatus | undefined => {
  try {
    const status = JSON.parse(readFileSync(file, 'utf8')) as Partial<DaemonStatus>;
    return Number.isInteger(status.pid) &&
      (status.pid ?? 0) > 0 &&
      typeof status.script === 'string'
      ? (status as DaemonStatus)
      : undefined;
  } catch {
    return undefined;
  }
};

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * The core a live daemon runs from, as its folder name under `coresDir`; core GC must keep it,
 * since the daemon forks that core's stream host for every new session.
 */
export const pinnedDaemonCore = (
  statusFile: string,
  coresDir: string,
  alive: (pid: number) => boolean = isAlive,
): string | undefined => {
  const status = readDaemonStatus(statusFile);
  if (!status || !alive(status.pid)) return undefined;
  const relative = path.relative(coresDir, status.script);
  if (relative.startsWith('..') || path.isAbsolute(relative)) return undefined;
  return relative.split(path.sep)[0] || undefined;
};
