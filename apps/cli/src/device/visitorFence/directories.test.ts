import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ensureVisitorRoot,
  listVisitorDirectories,
  removeVisitorDirectory,
  resolveSharedPaths,
} from './directories';

let home: string;
const visitor = { agentId: 'agt_1', visitorUserId: 'user_1' };

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'visitor-dirs-')));
});
afterEach(() => rm(home, { force: true, recursive: true }));

describe('ensureVisitorRoot', () => {
  it('gives each visitor a directory of their own with each Agent', async () => {
    const first = await ensureVisitorRoot(visitor, home);
    const other = await ensureVisitorRoot({ ...visitor, visitorUserId: 'user_2' }, home);
    const otherAgent = await ensureVisitorRoot({ ...visitor, agentId: 'agt_2' }, home);

    expect(first).toBe(path.join(home, 'share-visitors/agt_1/user_1'));
    expect(new Set([first, other, otherAgent]).size).toBe(3);
    // The same visitor comes back to the same directory.
    expect(await ensureVisitorRoot(visitor, home)).toBe(first);
    expect((await stat(path.join(first, '.tmp'))).isDirectory()).toBe(true);
  });

  it('refuses an id that is not one, instead of leaving the visitors folder', async () => {
    for (const visitorUserId of ['..', '../user_2', 'a/b', '', '.'])
      await expect(ensureVisitorRoot({ ...visitor, visitorUserId }, home)).rejects.toThrow();
  });

  it('refuses a directory that was replaced with a link', async () => {
    await mkdir(path.join(home, 'share-visitors/agt_1'), { recursive: true });
    await mkdir(path.join(home, 'private'));
    await symlink(path.join(home, 'private'), path.join(home, 'share-visitors/agt_1/user_1'));

    await expect(ensureVisitorRoot(visitor, home)).rejects.toThrow('not usable');
  });
});

describe('resolveSharedPaths', () => {
  it('opens the named directories and skips one that is gone', async () => {
    await mkdir(path.join(home, 'live2d'));

    expect(await resolveSharedPaths(['~/live2d', path.join(home, 'gone')], home)).toEqual([
      path.join(home, 'live2d'),
    ]);
  });

  it('refuses a directory that would open the home, a sign-in or another visitor', async () => {
    await mkdir(path.join(home, '.ssh'));
    await mkdir(path.join(home, 'share-visitors'));
    await symlink(home, path.join(home, 'link-to-home'));

    for (const shared of ['~', '~/', '/', '~/.ssh', '~/share-visitors', '~/link-to-home', '/proc'])
      if (shared !== '/proc' || process.platform === 'linux')
        await expect(resolveSharedPaths([shared], home)).rejects.toThrow('cannot be shared');
    await expect(resolveSharedPaths(['live2d'], home)).rejects.toThrow('not an absolute path');
  });
});

describe('visitor storage', () => {
  it('lists what each visitor stores and deletes one without touching the others', async () => {
    const root = await ensureVisitorRoot(visitor, home);
    const other = await ensureVisitorRoot({ ...visitor, visitorUserId: 'user_2' }, home);
    await writeFile(path.join(root, 'big.bin'), Buffer.alloc(200_000, 1));
    await writeFile(path.join(home, 'keep.txt'), 'owner');
    await symlink(path.join(home, 'keep.txt'), path.join(root, 'link'));

    const { directories, limitBytes } = await listVisitorDirectories({ agentId: 'agt_1' }, home);
    expect(directories.map((item) => item.visitorUserId)).toEqual(['user_1', 'user_2']);
    expect(directories[0].bytes).toBeGreaterThanOrEqual(200_000);
    expect(limitBytes).toBe(2 * 1024 ** 3);

    await removeVisitorDirectory(visitor, home);
    await expect(stat(root)).rejects.toThrow();
    expect((await stat(other)).isDirectory()).toBe(true);
    expect((await stat(path.join(home, 'keep.txt'))).isFile()).toBe(true);
  });

  it('is empty for an Agent no visitor used', async () => {
    expect((await listVisitorDirectories({ agentId: 'agt_9' }, home)).directories).toEqual([]);
  });
});
