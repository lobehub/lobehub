import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { MarketService } from '@/server/services/market';

const { join } = nodePath;

vi.mock('@/envs/app', () => ({ appEnv: { APP_URL: 'https://lobehub.example.com' } }));
vi.mock('@/envs/sandbox', () => ({
  sandboxEnv: {
    ONLYBOXES_BASE_URL: 'https://onlyboxes.example.com',
    ONLYBOXES_JIT_SIGNING_KEY: 'key',
  },
}));

/** A sandbox that is the shell of this computer, where nobody installed Python. */
describe('file tools of Onlyboxes in an image without Python', () => {
  let dir: string;
  let commands: string[];
  /** What a command answers that this computer may not have as the sandbox does, such as `stat -c`. */
  let canned: ((command: string) => string | undefined) | undefined;

  const call = async (tool: string, params: Record<string, unknown>) => {
    const { OnlyboxesSandboxProvider } = await import('./onlyboxes');
    return new OnlyboxesSandboxProvider({
      marketService: {} as MarketService,
      topicId: 'topic-1',
      userId: 'user-1',
    }).callTool(tool, params);
  };
  const put = (path: string, content: string | Buffer) => writeFileSync(join(dir, path), content);
  const read = (path: string) => readFileSync(join(dir, path), 'utf8');

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'onlyboxes-'));
    commands = [];
    canned = undefined;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      const { command } = JSON.parse(String(init.body)) as { command: string };
      commands.push(command);
      const known = canned?.(command);
      if (known !== undefined) return Response.json({ exit_code: 0, stderr: '', stdout: known });
      const { status, stderr, stdout } = spawnSync(
        '/bin/sh',
        ['-c', `python3() { echo 'sh: 1: python3: not found' >&2; return 127; }\n${command}`],
        { cwd: dir, encoding: 'utf8' },
      );
      return Response.json({ exit_code: status, stderr, stdout });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(dir, { force: true, recursive: true });
  });

  it('writes a file in parts, and looks for no Python', async () => {
    const content = `${"it's $HOME \\n `x` 你好\n".repeat(5000)}end`;
    const path = join(dir, 'new folder/a b.R');
    expect(await call('writeFile', { content, createDirectories: true, path })).toEqual({
      result: { bytesWritten: Buffer.byteLength(content), success: true },
      success: true,
    });
    expect(read('new folder/a b.R')).toBe(content);
    expect(commands.length).toBeGreaterThan(2);
    expect(commands.join('\n')).not.toContain('python3');
  });

  it('says why a file was not written', async () => {
    const result = await call('writeFile', { content: 'x', path: join(dir, 'none/a.txt') });
    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('none/a.txt');
  });

  it('reads the lines asked for', async () => {
    put('a.txt', 'one\r\ntwo 你\nthree');
    expect(
      (await call('readFile', { endLine: 2, path: join(dir, 'a.txt'), startLine: 2 })).result,
    ).toEqual({
      charCount: 6,
      content: 'two 你\n',
      filename: 'a.txt',
      totalCharCount: 15,
      totalLineCount: 3,
    });
    const missing = await call('readFile', { path: join(dir, 'b.txt') });
    expect(missing).toMatchObject({ result: null, success: false });
    expect(missing.error?.message).toContain('No such file');
  });

  it('edits the first or every place, and takes the text as it is', async () => {
    put('a.txt', 'x.y x.y xzy\n');
    const path = join(dir, 'a.txt');
    expect((await call('editFile', { path, replace: '$&\n', search: 'x.y' })).result).toMatchObject(
      {
        linesAdded: 1,
        linesDeleted: 0,
        replacements: 1,
      },
    );
    expect(read('a.txt')).toBe('$&\n x.y xzy\n');
    await call('editFile', { all: true, path, replace: '', search: 'x' });
    expect(read('a.txt')).toBe('$&\n .y zy\n');
    expect(await call('editFile', { path, replace: 'b', search: 'nope' })).toMatchObject({
      error: { message: 'search text not found' },
      success: false,
    });
  });

  it('finds lines by a pattern, and refuses one that would mean something else', async () => {
    mkdirSync(join(dir, 'src'));
    put('src/a:b.ts', 'const a1 = 1;\nlet b;\nconst a22 = 2;\n');
    put('src/c.md', 'const a3 = 3;\n');
    const grep = (pattern: string, more = {}) =>
      call('grepContent', { directory: dir, pattern, ...more });
    expect((await grep('a\\d+ =', { filePattern: '*.ts' })).result).toEqual({
      matches: [
        { line: 'const a1 = 1;', lineNumber: 1, path: join(dir, 'src/a:b.ts') },
        { line: 'const a22 = 2;', lineNumber: 3, path: join(dir, 'src/a:b.ts') },
      ],
      totalMatches: 2,
    });
    expect((await grep('const', { recursive: false })).result).toEqual({
      matches: [],
      totalMatches: 0,
    });
    expect((await grep('(')).error?.message).toContain('does not support this pattern');
  });

  it('matches names as Python does', async () => {
    for (const path of ['src/deep/er', '.git']) mkdirSync(join(dir, path), { recursive: true });
    for (const path of ['a.ts', 'src/b.ts', 'src/deep/er/c.ts', 'src/d.tsx', '.git/e.ts', '.f.ts'])
      put(path, '');
    const glob = async (pattern: string) =>
      ((await call('globFiles', { directory: dir, pattern })).result.files as string[])
        .map((x) => x.slice(dir.length + 1))
        .sort();
    expect(await glob('**/*.ts')).toEqual(['a.ts', 'src/b.ts', 'src/deep/er/c.ts']);
    expect(await glob('*.ts')).toEqual(['a.ts']);
    expect(await glob('src/[!b].ts*')).toEqual(['src/d.tsx']);
    expect(await glob('.*.ts')).toEqual(['.f.ts']);
    expect(await glob('src/b.ts')).toEqual(['src/b.ts']);
  });

  it('moves files, and replaces nothing in a directory', async () => {
    mkdirSync(join(dir, 'to'));
    put('a', 'a');
    put('b', 'new');
    put('to/b', 'old');
    const move = (source: string) => ({ destination: join(dir, 'to'), source: join(dir, source) });
    const { result } = await call('moveFiles', { operations: [move('a'), move('b')] });
    expect(result).toMatchObject({
      results: [{ success: true }, { success: false }],
      successCount: 1,
    });
    expect([read('to/a'), read('to/b')]).toEqual(['a', 'old']);
  });

  it('lists and searches with size and time', async () => {
    mkdirSync(join(dir, 'src'));
    const lines = [
      '10\t1700000000\tregular file\t/w/a.ts',
      '4096\t1700000009\tdirectory\t/w/src',
      '30\t1800000000\tregular file\t/w/b c.ts',
    ];
    canned = (command) =>
      command.includes('stat -L') ? Buffer.from(lines.join('\n')).toString('base64') : undefined;
    expect((await call('listFiles', { directoryPath: dir })).result).toMatchObject({
      files: [
        { isDirectory: false, name: 'a.ts' },
        { isDirectory: true, name: 'src' },
        { name: 'b c.ts', size: 30 },
      ],
      totalCount: 3,
    });
    const search = {
      directory: dir,
      fileTypes: ['ts'],
      limit: 1,
      sortBy: 'size',
      sortDirection: 'desc',
    };
    expect((await call('searchFiles', search)).result).toEqual({
      results: [{ mtime: 1_800_000_000, name: 'b c.ts', path: '/w/b c.ts', size: 30 }],
      totalCount: 2,
    });
  });
});
