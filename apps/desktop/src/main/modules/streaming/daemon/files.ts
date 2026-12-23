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
    pid: path.join(dir, 'daemon.pid'),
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

/** Reads the pid a running daemon wrote; undefined when there is none or it is unreadable. */
export const readDaemonPid = (file: string) => {
  try {
    const pid = Number.parseInt(readFileSync(file, 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
};
