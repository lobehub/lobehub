import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  assertDeviceSearchResult,
  directoryGlobOptions,
  getFileVersion,
  withDeviceDirectory,
} from './deviceDirectory';
import { globLocalFiles } from './file/glob';

describe('device directory grant', () => {
  let base: string, root: string, scope: string, other: string;
  const grant = () => ({ root, path: scope });
  const run = (api: string, args: Record<string, unknown>) =>
    withDeviceDirectory(api, { ...args, __loopDirectory: grant() }, async (input) => input);

  beforeAll(async () => {
    base = await mkdtemp(path.join(tmpdir(), 'loop-file-grant-'));
    root = path.join(base, 'root');
    scope = path.join(root, 'project');
    other = path.join(base, 'other');
    await mkdir(path.join(scope, 'src'), { recursive: true });
    await mkdir(other);
    await writeFile(path.join(scope, 'src', 'note.txt'), 'approved');
    await writeFile(path.join(other, 'other.txt'), 'restricted');
    await symlink(other, path.join(scope, 'external'), 'junction');
    await symlink(path.join(other, 'other.txt'), path.join(scope, 'forbidden.txt'), 'file');
    await symlink(path.join(other, 'absent.txt'), path.join(scope, 'dangling.txt'), 'file');
    await symlink(other, path.join(root, 'redirect'), 'junction');
  });
  afterAll(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });
  it('resolves real paths before execution and removes the control envelope', async () => {
    const actual = await realpath(scope);
    const read = await run('readFile', { path: path.join(scope, 'src', 'note.txt'), cwd: scope });
    expect(read).toEqual({ cwd: actual, path: path.join(actual, 'src', 'note.txt') });
    const args = { path: path.join(scope, 'new', 'note.txt') };
    const version = await getFileVersion({ api: 'writeFile', args, __loopDirectory: grant() });
    const written = await withDeviceDirectory(
      'writeFile',
      {
        ...args,
        __loopDirectory: { ...grant(), ...version },
        cwd: scope,
      },
      async (input) => input,
    );
    expect(written.path).toBe(path.join(actual, 'new', 'note.txt'));
    expect(
      await run('runCommand', { cwd: scope, command: 'echo ok', sandbox: true }),
    ).toMatchObject({ cwd: actual, sandbox: true });
    expect(
      await run('searchFiles', { scope, onlyIn: other, directory: other, cwd: scope }),
    ).toEqual({ scope: actual });
  });
  it('refuses linked parents, leaf aliases and dangling links before reads, writes and moves', async () => {
    const touch = vi.fn();
    for (const [api, args] of [
      ['readFile', { path: path.join(scope, 'external', 'other.txt') }],
      ['readFile', { path: path.join(scope, 'forbidden.txt') }],
      ['readFile', { path: path.join(other, 'other.txt') }],
      ['writeFile', { path: path.join(scope, 'dangling.txt') }],
      ['editFile', { file_path: path.join(scope, 'forbidden.txt') }],
      [
        'moveFiles',
        {
          items: [
            {
              oldPath: path.join(scope, 'src', 'note.txt'),
              newPath: path.join(scope, 'external', 'new.txt'),
            },
          ],
        },
      ],
      ['runCommand', { cwd: other }],
      ['unknown', { cwd: scope }],
    ] as const) {
      await expect(
        withDeviceDirectory(api, { ...args, __loopDirectory: grant() }, touch),
      ).rejects.toThrow('approved working directory');
    }
    await expect(
      withDeviceDirectory(
        'runCommand',
        {
          cwd: path.join(root, 'redirect'),
          __loopDirectory: { root, path: path.join(root, 'redirect') },
        },
        touch,
      ),
    ).rejects.toThrow('approved working directory');
    expect(touch).not.toHaveBeenCalled();
  });
  it('checks the search root and literal glob prefixes, including expanded alternatives', async () => {
    for (const pattern of [
      'external/*.txt',
      '{src,external}/*.txt',
      'forbidden.txt',
      '../**/*',
      '**/{../,src/}*',
    ])
      await expect(run('globFiles', { scope, pattern })).rejects.toThrow(
        'approved working directory',
      );
    await expect(
      run('grepContent', { scope: path.join(scope, 'external'), pattern: 'string' }),
    ).rejects.toThrow('approved working directory');
  });
  it('keeps linked descendants out of wildcard results without changing concurrent legacy calls', async () => {
    const scoped = withDeviceDirectory(
      'globFiles',
      { scope, pattern: '**/*.txt', __loopDirectory: grant() },
      async (args) => {
        expect(directoryGlobOptions()).toEqual({ followSymbolicLinks: false });
        await expect(assertDeviceSearchResult(await realpath(other))).rejects.toThrow(
          'approved working directory',
        );
        return globLocalFiles({ scope: String(args.scope), pattern: '**/*.txt' });
      },
    );
    const legacy = { cwd: other };
    expect(
      await withDeviceDirectory('old', legacy, async (args) => {
        expect(directoryGlobOptions()).toEqual({});
        return args;
      }),
    ).toBe(legacy);
    const result = await scoped;
    expect(result.success).toBe(true);
    expect(result.files).toEqual(['src/note.txt']);
  });
});
