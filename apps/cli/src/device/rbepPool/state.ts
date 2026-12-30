import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * On-disk coordination for the local RBEP connection pool host (mode 0700/0600):
 * - `rbep-pool.json`: active endpoint + per-host auth token.
 * - `rbep-pool.lock`: exclusive single-host lock holding the host pid, with
 *   inode-checked stale reclaim matching `apps/cli/src/term/state.ts`.
 */
export interface PoolHostState {
  capabilities?: string[];
  endpoint: string;
  pid: number;
  token: string;
  version: string;
}

export const getPoolStatePath = (home: string) => path.join(home, 'rbep-pool.json');
export const getPoolLockPath = (home: string) => path.join(home, 'rbep-pool.lock');

/** macOS caps a Unix socket path at 104 bytes (Linux at 108); leave room for NUL. */
const MAX_UNIX_SOCKET_PATH = 100;
export const POOL_LOCK_STALE_AFTER_MS = 30_000;

export const readPoolHostState = (home: string): PoolHostState | undefined => {
  try {
    const state = JSON.parse(fs.readFileSync(getPoolStatePath(home), 'utf8'));
    if (typeof state?.endpoint === 'string' && typeof state?.token === 'string') return state;
  } catch {
    // Missing or half-written: no pool host to talk to.
  }
  return undefined;
};

export const writePoolHostState = (home: string, state: PoolHostState) => {
  const target = getPoolStatePath(home);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporary, target);
};

export const removePoolHostState = (home: string, token: string) => {
  if (readPoolHostState(home)?.token === token) {
    fs.rmSync(getPoolStatePath(home), { force: true });
  }
};

export const createPoolEndpoint = (home: string, platform: NodeJS.Platform = process.platform) => {
  const id = randomBytes(8).toString('hex');
  if (platform === 'win32') return `\\\\.\\pipe\\lobehub-rbep-pool-${id}`;

  const socketPath = path.join(home, `rbep-pool-${id}.sock`);
  if (Buffer.byteLength(socketPath) <= MAX_UNIX_SOCKET_PATH) return socketPath;

  const uid = process.getuid?.() ?? 0;
  const dir = path.join(os.tmpdir(), `lobehub-rbep-pool-${uid}`);
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private directory of this user; remove it and retry.`);
  }
  return path.join(dir, `rbep-pool-${id}.sock`);
};

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

export const acquirePoolHostLock = async (
  home: string,
  isHolderReachable: () => Promise<boolean>,
): Promise<boolean> => {
  const lockPath = getPoolLockPath(home);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }

    let holder: number;
    let age: number;
    let inode: number;
    try {
      holder = Number(fs.readFileSync(lockPath, 'utf8').trim());
      const stat = fs.statSync(lockPath);
      age = Date.now() - stat.mtimeMs;
      inode = stat.ino;
    } catch {
      continue;
    }
    const stale =
      !Number.isSafeInteger(holder) ||
      holder <= 0 ||
      !isProcessAlive(holder) ||
      (age > POOL_LOCK_STALE_AFTER_MS && !(await isHolderReachable()));
    if (!stale) return false;
    try {
      if (fs.statSync(lockPath).ino !== inode) continue;
    } catch {
      continue;
    }
    fs.rmSync(lockPath, { force: true });
  }
  return false;
};

export const releasePoolHostLock = (home: string) => {
  const lockPath = getPoolLockPath(home);
  try {
    if (Number(fs.readFileSync(lockPath, 'utf8').trim()) === process.pid) {
      fs.rmSync(lockPath);
    }
  } catch {
    // Already gone.
  }
};
