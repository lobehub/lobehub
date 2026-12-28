import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCliDirName } from '../constants/identity';
import type { SkillLibrary } from '../skillSync/remote';
import { registerSkillSyncCommands } from './skillSync';

const mocks = vi.hoisted(() => ({ library: {} as SkillLibrary, userId: '' }));
vi.mock('../api/client', () => ({ getTrpcClient: async () => ({}) }));
vi.mock('../api/workspace', () => ({ resolveWorkspaceId: () => undefined }));
vi.mock('../settings/webUrl', () => ({ resolveWebUrl: () => 'https://lobe.test' }));
vi.mock('../auth/resolveToken', () => ({
  resolveToken: async () => ({ serverUrl: 'https://lobe.test', userId: mocks.userId }),
}));
vi.mock(import('../skillSync/remote'), async (importOriginal) => ({
  ...(await importOriginal()),
  createSkillLibrary: () => mocks.library,
}));

describe('lh skill push', () => {
  let home: string;
  const push = async () => {
    const program = new Command().exitOverride();
    registerSkillSyncCommands(program);
    await program.parseAsync(['push', 'deploy', '--json'], { from: 'user' });
  };

  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'skill-command-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await mkdir(path.join(home, '.agents/skills/deploy'), { recursive: true });
    await writeFile(
      path.join(home, '.agents/skills/deploy/SKILL.md'),
      '---\nname: deploy\ndescription: Mine\n---\n\nMine\n',
    );
  });
  afterEach(async () => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await rm(home, { force: true, recursive: true });
  });

  it('hands out the page of the skill it uploaded, and of one that was already the same', async () => {
    mocks.userId = 'account-a';
    mocks.library = {
      fetch: vi.fn(),
      list: async () => [],
      publish: async () => ({ id: 'skl_1', name: 'deploy', status: 'created', version: 1 }),
    };
    await push();
    const [[printed]] = vi.mocked(console.log).mock.calls;
    expect(JSON.parse(printed)).toMatchObject([
      { action: 'pushed', id: 'skl_1', url: 'https://lobe.test/skills/skl_1' },
    ]);

    mocks.library.list = async () => [{ id: 'skl_1', name: 'deploy', version: 1 }];
    await push();
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0])).toMatchObject([
      { action: 'unchanged', url: 'https://lobe.test/skills/skl_1' },
    ]);
  });

  it('does not let a link made under one account vouch for another account’s skill', async () => {
    const publish = vi.fn(async () => ({
      id: 'skill-a',
      name: 'deploy',
      status: 'created' as const,
      version: 1,
    }));
    mocks.library = { fetch: vi.fn(), list: async () => [], publish };
    mocks.userId = 'account-a';
    await push();
    expect(publish).toHaveBeenCalledTimes(1);

    const theirs = { id: 'skill-b', name: 'deploy', version: 1 };
    mocks.library = {
      fetch: async () => ({ ...theirs, files: new Map([['SKILL.md', new Uint8Array([1])]]) }),
      list: async () => [theirs],
      publish,
    };
    mocks.userId = 'account-b';
    await push();

    expect(publish).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    // Each account has a folder of its own, and the second one linked nothing.
    expect(await readdir(path.join(home, resolveCliDirName(), 'skill-sync'))).toHaveLength(1);
  });
});
