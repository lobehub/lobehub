import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireHostLock, getTermLockPath, LOCK_STALE_AFTER_MS, releaseHostLock } from './state';

describe('acquireHostLock', () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-term-lock-'));
  });
  afterEach(() => fs.rmSync(home, { force: true, recursive: true }));

  it('lets only one of two concurrent starters reclaim a stale lock', async () => {
    // A lock whose pid is alive (reused by an unrelated process) but old, with
    // no host answering: both starters judge it stale while awaiting the check.
    const lockPath = getTermLockPath(home);
    fs.writeFileSync(lockPath, String(process.pid));
    const old = (Date.now() - LOCK_STALE_AFTER_MS * 2) / 1000;
    fs.utimesSync(lockPath, old, old);
    const unreachable = () =>
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20));

    const results = await Promise.all([
      acquireHostLock(home, unreachable),
      acquireHostLock(home, unreachable),
    ]);

    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('steps aside while a live, reachable holder keeps the lock', async () => {
    fs.writeFileSync(getTermLockPath(home), String(process.pid));
    expect(await acquireHostLock(home, async () => true)).toBe(false);
  });

  it('reclaims a lock whose holder is gone and releases its own', async () => {
    fs.writeFileSync(getTermLockPath(home), '999999999');
    expect(await acquireHostLock(home, async () => false)).toBe(true);
    releaseHostLock(home);
    expect(fs.existsSync(getTermLockPath(home))).toBe(false);
  });
});
