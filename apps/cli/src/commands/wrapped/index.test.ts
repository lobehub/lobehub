import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getValidToken } from '../../auth/refresh';
import { pickAuthSource } from '../../auth/source';
import { registerWrappedCommand } from './index';
import { openUrlInBrowser, publishWrappedPayload } from './publish';
import { WRAPPED_SKILL_ID } from './skill';
import { WRAPPED_LOCAL_SCHEMA_VERSION } from './types';

vi.mock('../../auth/source', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    pickAuthSource: vi.fn(actual.pickAuthSource as (...args: unknown[]) => unknown),
  };
});

vi.mock('../../auth/refresh', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getValidToken: vi.fn(actual.getValidToken as (...args: unknown[]) => unknown),
  };
});

const tmpDirs: string[] = [];

const makeTmp = async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lh-wrapped-skill-'));
  tmpDirs.push(dir);
  return dir;
};

afterEach(async () => {
  vi.restoreAllMocks();
  while (tmpDirs.length > 0) {
    await rm(tmpDirs.pop()!, { force: true, recursive: true });
  }
});

describe('lh wrapped command registration and skill init', () => {
  it('registers lowercase kebab-case subcommands wrapped / scan / publish / skill init', () => {
    const program = new Command('lh');
    registerWrappedCommand(program);

    const wrapped = program.commands.find((c) => c.name() === 'wrapped');
    expect(wrapped).toBeDefined();

    const subNames = wrapped!.commands.map((c) => c.name());
    expect(subNames).toEqual(expect.arrayContaining(['scan', 'publish', 'skill']));

    const skill = wrapped!.commands.find((c) => c.name() === 'skill');
    expect(skill?.commands.map((c) => c.name())).toContain('init');
  });

  it('installs lobehub-wrapped SKILL.md via `lh wrapped skill init --dir`', async () => {
    const dir = await makeTmp();
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const program = new Command('lh');
    registerWrappedCommand(program);
    await program.parseAsync(['node', 'lh', 'wrapped', 'skill', 'init', '--dir', dir, '--json']);

    const skillPath = path.join(dir, '.agents/skills', WRAPPED_SKILL_ID, 'SKILL.md');
    const content = await readFile(skillPath, 'utf8');
    expect(content).toContain(`name: ${WRAPPED_SKILL_ID}`);
    expect(content).toContain('lh wrapped --year 2026');
    expect(logSpy).toHaveBeenCalled();
  });

  it('rejects non-HTTP(S) URLs in openUrlInBrowser before spawning a process', async () => {
    expect(await openUrlInBrowser('file:///etc/passwd')).toBe(false);
    expect(await openUrlInBrowser('javascript:alert(1)')).toBe(false);
    expect(await openUrlInBrowser('not a url')).toBe(false);
  });

  it('surfaces stored-credential refresh failures instead of silently publishing anonymously', async () => {
    vi.mocked(pickAuthSource).mockReturnValue({ kind: 'stored', token: 'expired-token' });
    vi.mocked(getValidToken).mockResolvedValue({ detail: 'invalid_grant', status: 'spent' });

    await expect(
      publishWrappedPayload({
        payload: {
          agents: [],
          handleLabel: 'dev',
          platform: 'darwin-arm64',
          scannedAt: '2026-12-29T00:00:00.000Z',
          schemaVersion: WRAPPED_LOCAL_SCHEMA_VERSION,
          timezone: 'UTC',
          year: 2026,
        },
        serverUrl: 'http://localhost:3303',
      }),
    ).rejects.toThrow(/Failed to refresh stored LobeHub credentials \(spent: invalid_grant\)/);
  });
});
