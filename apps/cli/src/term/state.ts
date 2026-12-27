import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * On-disk coordination for the term host, all inside the CLI home (0700):
 *
 * - `term.json` (0600): where the running host listens and the token it
 *   expects. Clients read it; only the host that holds the lock writes it.
 * - `term.lock`: created exclusively by the one host allowed to run, holding
 *   its pid. A second host that finds it held by a live process steps aside,
 *   so concurrent `lh term new` calls never end up on different hosts.
 */
export interface TermHostState {
  endpoint: string;
  pid: number;
  token: string;
  version: string;
}

export const getTermStatePath = (home: string) => path.join(home, 'term.json');
export const getTermLockPath = (home: string) => path.join(home, 'term.lock');

/** macOS caps a socket path at 104 bytes (Linux at 108); leave room for the terminator. */
const MAX_UNIX_SOCKET_PATH = 100;
/** A lock whose host never wrote a reachable state this long after taking it is stale. */
export const LOCK_STALE_AFTER_MS = 30_000;

export const readHostState = (home: string): TermHostState | undefined => {
  try {
    const state = JSON.parse(fs.readFileSync(getTermStatePath(home), 'utf8'));
    if (typeof state?.endpoint === 'string' && typeof state?.token === 'string') return state;
  } catch {
    // Missing or half-written: no host to talk to.
  }
  return undefined;
};

export const writeHostState = (home: string, state: TermHostState) => {
  const target = getTermStatePath(home);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temporary, target);
};

/** Remove the state file if it still describes this host. */
export const removeHostState = (home: string, token: string) => {
  if (readHostState(home)?.token === token) fs.rmSync(getTermStatePath(home), { force: true });
};

/**
 * A fresh, unguessable endpoint: a named pipe on Windows, otherwise a socket in
 * the CLI home, or in a private per-user directory when the home path is too
 * long for a socket.
 */
export const createEndpoint = (home: string, platform: NodeJS.Platform = process.platform) => {
  const id = randomBytes(8).toString('hex');
  if (platform === 'win32') return `\\\\.\\pipe\\lobehub-term-${id}`;

  const socketPath = path.join(home, `term-${id}.sock`);
  if (Buffer.byteLength(socketPath) <= MAX_UNIX_SOCKET_PATH) return socketPath;

  const uid = process.getuid?.() ?? 0;
  const dir = path.join(os.tmpdir(), `lobehub-term-${uid}`);
  fs.mkdirSync(dir, { mode: 0o700, recursive: true });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new Error(`${dir} is not a private directory of this user; remove it and retry.`);
  }
  return path.join(dir, `term-${id}.sock`);
};

const isProcessAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/**
 * Take the single-host lock. Returns `false` while another live host holds it.
 * `isHolderReachable` lets a lock whose pid was reused by an unrelated process
 * be reclaimed once it is old enough and no host answers.
 */
export const acquireHostLock = async (
  home: string,
  isHolderReachable: () => Promise<boolean>,
): Promise<boolean> => {
  const lockPath = getTermLockPath(home);
  for (let attempt = 0; attempt < 2; attempt++) {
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
      continue; // Released between our open and read; try again.
    }
    const stale =
      !Number.isSafeInteger(holder) ||
      holder <= 0 ||
      !isProcessAlive(holder) ||
      (age > LOCK_STALE_AFTER_MS && !(await isHolderReachable()));
    if (!stale) return false;
    // Another starter may have reclaimed it and taken a fresh lock while we
    // awaited the reachability check; never delete that one.
    try {
      if (fs.statSync(lockPath).ino !== inode) continue;
    } catch {
      continue;
    }
    fs.rmSync(lockPath, { force: true });
  }
  return false;
};

/** Release the lock if this process still holds it. */
export const releaseHostLock = (home: string) => {
  const lockPath = getTermLockPath(home);
  try {
    if (Number(fs.readFileSync(lockPath, 'utf8').trim()) === process.pid) fs.rmSync(lockPath);
  } catch {
    // Already gone.
  }
};
