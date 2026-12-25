import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
    const stateFile = await readFile(
      path.join(home, resolveCliDirName(), 'skill-sync.json'),
      'utf8',
    );
    expect(Object.keys(JSON.parse(stateFile))).toEqual([
      'https://lobe.test#user:account-a#personal',
    ]);
  });
});
