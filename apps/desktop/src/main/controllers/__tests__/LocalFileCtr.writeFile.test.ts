import type * as FileSystem from 'node:fs/promises';
import { mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import LocalFileCtr from '../LocalFileCtr';

vi.mock('electron', () => ({
  dialog: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn() },
}));
vi.mock('@/utils/net-fetch', () => ({ netFetch: vi.fn() }));
vi.mock('@/utils/file-system', () => ({ makeSureDirExist: vi.fn() }));

// Exercise the real filesystem, including exclusive creation, rename and
// verification. Only the individual errors we cannot reliably cause are injected.
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FileSystem>();
  return { ...fs, open: vi.fn(fs.open), readFile: vi.fn(fs.readFile) };
});

const actual = await vi.importActual<typeof FileSystem>('node:fs/promises');

describe('LocalFileCtr file writes', () => {
  let dir: string;
  let file: string;
  let controller: LocalFileCtr;
  const edit = (old_string = 'Hello', new_string = 'Hi', replace_all = false) =>
    controller.handleEditFile({ file_path: file, old_string, new_string, replace_all });
  const read = () => readFile(file, 'utf8');

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'local-file-write-'));
    file = path.join(dir, 'file.txt');
    controller = new LocalFileCtr({
      appStoragePath: dir,
      getService: vi.fn(),
      toolDetectorManager: { getBestTool: vi.fn() },
    } as unknown as App);
  });
  afterEach(async () => {
    vi.mocked(open).mockReset();
    vi.mocked(readFile).mockReset();
    await rm(dir, { force: true, recursive: true });
  });

  it('creates and verifies a new file through an exclusive sibling', async () => {
    const result = await controller.handleWriteFile({ path: file, content: 'test content' });
    expect(result).toEqual({ success: true });
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\.file\.txt\.[a-f0-9]+\.tmp$/), 'wx');
    expect(await read()).toBe('test content');
    expect(await readdir(dir)).toEqual(['file.txt']);
  });

  it('does not overwrite or remove a temporary file created by another writer', async () => {
    vi.mocked(open).mockImplementationOnce(async (temp, ...args) => {
      await writeFile(temp, 'other writer', { flag: 'wx' });
      return actual.open(temp, ...args);
    });
    const result = await controller.handleWriteFile({ path: file, content: 'test content' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('EEXIST');
    const [temp] = vi.mocked(open).mock.calls[0];
    expect(await readFile(temp, 'utf8')).toBe('other writer');
    await expect(read()).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('rejects an empty path before opening a file', async () => {
    expect(await controller.handleWriteFile({ path: '', content: 'test content' })).toEqual({
      success: false,
      error: 'Path cannot be empty',
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('rejects missing content before opening a file', async () => {
    expect(await controller.handleWriteFile({ path: file, content: undefined as never })).toEqual({
      success: false,
      error: 'Content cannot be empty',
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('surfaces an open failure and leaves no files behind', async () => {
    vi.mocked(open).mockRejectedValueOnce(new Error('Write failed'));
    expect(await controller.handleWriteFile({ path: file, content: 'test content' })).toEqual({
      success: false,
      error: 'Failed to write file: Write failed',
    });
    expect(await readdir(dir)).toEqual([]);
  });

  it('edits a unique occurrence and returns the actual diff path', async () => {
    await writeFile(file, 'Hello world\nGreetings again\nGoodbye world');
    const result = await edit();
    expect(result).toMatchObject({
      success: true,
      replacements: 1,
      linesAdded: 1,
      linesDeleted: 1,
    });
    expect(result.diffText).toContain(`diff --git a${file} b${file}`);
    expect(await read()).toBe('Hi world\nGreetings again\nGoodbye world');
  });

  it('rejects an ambiguous target without writing', async () => {
    const original = 'Hello world\nHello again\nGoodbye world';
    await writeFile(file, original);
    const result = await edit();
    expect(result).toMatchObject({ success: false, replacements: 0 });
    expect(result.error).toContain('not unique');
    expect(result.error).toContain('L1, L2');
    expect(open).not.toHaveBeenCalled();
    expect(await read()).toBe(original);
  });

  it('replaces every match only when requested', async () => {
    await writeFile(file, 'Hello world\nHello again\nHello there');
    expect(await edit('Hello', 'Hi', true)).toMatchObject({
      success: true,
      replacements: 3,
      linesAdded: 3,
      linesDeleted: 3,
    });
    expect(await read()).toBe('Hi world\nHi again\nHi there');
  });

  it('counts multiple inserted lines', async () => {
    await writeFile(file, 'function test() {\n  console.log("old");\n}');
    expect(
      await edit('console.log("old");', 'console.log("new");\n  console.log("added");'),
    ).toMatchObject({ success: true, replacements: 1, linesAdded: 2, linesDeleted: 1 });
    expect(await read()).toContain('console.log("new");\n  console.log("added");');
  });

  it('diagnoses a missing target without writing', async () => {
    await writeFile(file, 'Hello world');
    const result = await edit('NonExistent', 'New');
    expect(result).toMatchObject({ success: false, replacements: 0 });
    expect(result.error).toContain(`The specified old_string was not found in ${file}`);
    expect(result.error).toContain('None of it appears in the file');
    expect(open).not.toHaveBeenCalled();
    expect(await read()).toBe('Hello world');
  });

  it('preserves the read error', async () => {
    vi.mocked(readFile).mockRejectedValueOnce(new Error('Permission denied'));
    expect(await edit()).toMatchObject({
      success: false,
      replacements: 0,
      error: 'Permission denied',
    });
    expect(open).not.toHaveBeenCalled();
  });

  it('closes the handle and cleans up only its own temp file on a full disk', async () => {
    await writeFile(file, 'Hello world');
    vi.mocked(open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      vi.spyOn(handle, 'writeFile').mockRejectedValueOnce(new Error('Disk full'));
      return handle;
    });
    expect(await edit()).toMatchObject({ success: false, error: 'Disk full' });
    const handle = await vi.mocked(open).mock.results[0].value;
    expect(handle.fd).toBe(-1);
    expect(await readdir(dir)).toEqual(['file.txt']);
    expect(await read()).toBe('Hello world');
  });

  it('includes the removed and added lines in the diff', async () => {
    await writeFile(file, 'line 1\nline 2\nline 3');
    const result = await edit('line 2', 'modified line 2');
    expect(result.success).toBe(true);
    expect(result.diffText).toContain(`diff --git a${file} b${file}`);
    expect(result.diffText).toContain('-line 2');
    expect(result.diffText).toContain('+modified line 2');
  });
});
