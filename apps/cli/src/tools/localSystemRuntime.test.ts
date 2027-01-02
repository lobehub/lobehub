import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { fileSearchMock } = vi.hoisted(() => ({
  fileSearchMock: {
    glob: vi.fn(),
    search: vi.fn(),
  },
}));

vi.mock('@lobechat/local-file-shell', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createFileSearchModule: vi.fn(() => fileSearchMock),
}));

describe('runLocalSystemTool file search routing', () => {
  beforeEach(() => {
    vi.resetModules();
    fileSearchMock.glob.mockReset();
    fileSearchMock.search.mockReset();
    fileSearchMock.glob.mockResolvedValue({
      files: ['/tmp/a.ts'],
      success: true,
      total_files: 1,
    });
    fileSearchMock.search.mockResolvedValue([
      {
        createdTime: new Date(),
        isDirectory: false,
        lastAccessTime: new Date(),
        modifiedTime: new Date(),
        name: 'a.ts',
        path: '/tmp/a.ts',
        size: 1,
        type: 'ts',
      },
    ]);
  });

  it('routes globFiles through the fallback factory with the default limit', async () => {
    const { runLocalSystemTool } = await import('./localSystemRuntime');

    await runLocalSystemTool('globFiles', { pattern: '**/*.ts', scope: '/tmp' });

    expect(fileSearchMock.glob).toHaveBeenCalledWith({
      limit: 100,
      pattern: '**/*.ts',
      scope: '/tmp',
    });
  });

  it('routes searchFiles through the fallback factory with an explicit limit', async () => {
    const { runLocalSystemTool } = await import('./localSystemRuntime');

    await runLocalSystemTool('searchFiles', {
      directory: '/tmp',
      keywords: 'a.ts',
      limit: 12,
    });

    expect(fileSearchMock.search).toHaveBeenCalledWith({
      directory: '/tmp',
      keywords: 'a.ts',
      limit: 12,
    });
  });

  it('routes searchFiles through the fallback factory with the default limit and resolved scope', async () => {
    const { runLocalSystemTool } = await import('./localSystemRuntime');

    await runLocalSystemTool('searchFiles', {
      directory: 'src',
      keywords: 'a.ts',
      scope: '/tmp',
    });

    expect(fileSearchMock.search).toHaveBeenCalledWith({
      directory: '/tmp/src',
      keywords: 'a.ts',
      limit: 100,
      scope: '/tmp',
    });
  });
});

describe('runLocalSystemTool moveFiles', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-move-files-'));
    fs.writeFileSync(path.join(cwd, 'a.txt'), 'a');
    fs.writeFileSync(path.join(cwd, 'b.txt'), 'b');
  });
  afterEach(() => fs.rmSync(cwd, { force: true, recursive: true }));

  it('moves files, with relative paths in the working directory', async () => {
    const { runLocalSystemTool } = await import('./localSystemRuntime');

    const result = await runLocalSystemTool('moveFiles', {
      cwd,
      items: [{ newPath: 'sub/c.txt', oldPath: 'a.txt' }],
    });

    expect(result).toMatchObject({ state: { successCount: 1, totalCount: 1 }, success: true });
    expect(fs.readFileSync(path.join(cwd, 'sub/c.txt'), 'utf8')).toBe('a');
    expect(fs.existsSync(path.join(cwd, 'a.txt'))).toBe(false);
  });

  it('does not overwrite a file that is already there', async () => {
    const { runLocalSystemTool } = await import('./localSystemRuntime');

    const result = await runLocalSystemTool('moveFiles', {
      items: [{ newPath: path.join(cwd, 'b.txt'), oldPath: path.join(cwd, 'a.txt') }],
    });

    expect(result).toMatchObject({
      state: {
        results: [{ error: expect.stringContaining('already exists'), success: false }],
        successCount: 0,
      },
    });
    expect(fs.readFileSync(path.join(cwd, 'b.txt'), 'utf8')).toBe('b');
  });
});
