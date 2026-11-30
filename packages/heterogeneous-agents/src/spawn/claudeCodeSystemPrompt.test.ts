import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  claudeCodeAppendsSystemPromptFile,
  prepareClaudeCodeSystemPrompt,
} from './claudeCodeSystemPrompt';

const fileArg = (args: string[]) => args[args.indexOf('--append-system-prompt-file') + 1];

describe('prepareClaudeCodeSystemPrompt', () => {
  let tempRoot: string;
  const originalTmpdir = process.env.TMPDIR;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(tmpdir(), 'lobehub-system-prompt-test-'));
    process.env.TMPDIR = tempRoot;
  });

  afterEach(async () => {
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    await rm(tempRoot, { force: true, recursive: true });
  });

  it('writes the text to a private file and appends it with the snapshot off', async () => {
    const text = 'Answer in Chinese.\n\nNever push to main.';
    const prepared = await prepareClaudeCodeSystemPrompt(text, [], { version: '2.1.332' });

    expect(prepared).toBeDefined();
    const filePath = fileArg(prepared!.args);
    expect(prepared!.args).toEqual([
      '--append-system-prompt-file',
      filePath,
      '--system-prompt-snapshot',
      'off',
    ]);
    expect(await readFile(filePath, 'utf8')).toBe(text);
    if (process.platform !== 'win32') expect((await stat(filePath)).mode & 0o777).toBe(0o600);

    await prepared!.cleanup();
    expect(existsSync(path.dirname(filePath))).toBe(false);
    // Idempotent: the exit path and an error path may both run it.
    await expect(prepared!.cleanup()).resolves.toBeUndefined();
  });

  it('carries a core instruction longer than a Windows command line', async () => {
    const text = 'x'.repeat(40_000);
    const prepared = await prepareClaudeCodeSystemPrompt(text, [], { version: '2.1.332' });

    expect(prepared!.args.join(' ').length).toBeLessThan(1000);
    expect(await readFile(fileArg(prepared!.args), 'utf8')).toBe(text);
    await prepared!.cleanup();
  });

  it('leaves the snapshot to a Claude Code that already stops recording', async () => {
    const prepared = await prepareClaudeCodeSystemPrompt('rules', [], { version: '2.1.264' });

    expect(prepared!.args).toEqual(['--append-system-prompt-file', fileArg(prepared!.args)]);
    await prepared!.cleanup();
  });

  it("keeps the launch's own snapshot choice", async () => {
    const prepared = await prepareClaudeCodeSystemPrompt(
      'rules',
      ['--system-prompt-snapshot', 'on'],
      { version: '2.1.332' },
    );

    expect(prepared!.args).not.toContain('--system-prompt-snapshot');
    await prepared!.cleanup();
  });

  it.each([
    ['empty text', '  \n ', [], '2.1.332', false],
    ['a Claude Code without the flag', 'rules', [], '2.0.32', true],
    ['an unknown version', 'rules', [], undefined, true],
    [
      "the user's own --append-system-prompt",
      'rules',
      ['--append-system-prompt', 'mine'],
      '2.1.332',
      true,
    ],
    ["the user's own file", 'rules', ['--append-system-prompt-file=/tmp/mine.md'], '2.1.332', true],
  ])('adds nothing for %s', async (_case, text, args, version, warns) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      prepareClaudeCodeSystemPrompt(text, args as string[], { version }),
    ).resolves.toBeUndefined();
    // Dropping a real instruction leaves a trace; there is nothing to say for an empty one.
    expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0);
    warn.mockRestore();
  });
});

describe('claudeCodeAppendsSystemPromptFile', () => {
  it.each([
    ['2.0.33', true],
    ['2.1.332 (Claude Code)', true],
    ['2.0.32', false],
    [undefined, false],
  ])('%s → %s', (version, expected) => {
    expect(claudeCodeAppendsSystemPromptFile(version)).toBe(expected);
  });
});
