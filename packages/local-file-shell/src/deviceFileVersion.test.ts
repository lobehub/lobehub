import { mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getFileVersion, withDeviceDirectory } from './deviceDirectory';
import { assertFileGrant, checkFileMutation } from './deviceFileVersion';
import { editLocalFile } from './file/edit';
import { moveLocalFiles } from './file/move';
import { writeLocalFile } from './file/write';

describe('authorized file revisions', () => {
  let root: string;
  let file: string;
  let target: string;
  const grant = () => ({ path: root, root });
  const inspect = (api: string, args: unknown) =>
    getFileVersion({ api, args, __loopDirectory: grant() });
  const authorize = async (api: string, args: Record<string, unknown>) => {
    const revision = await inspect(api, args);
    expect(revision).toEqual({ resourceVersion: expect.stringMatching(/^[a-f0-9]{64}$/) });
    return { ...args, __loopDirectory: { ...grant(), ...revision } };
  };
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'version-test-'));
    file = path.join(root, 'before.txt');
    target = path.join(root, 'after.txt');
    await writeFile(file, 'original');
  });
  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });
  it.each(['writeFile', 'editFile', 'moveFiles'])(
    'rejects a replacement with the same name and content before %s',
    async (api) => {
      const args =
        api === 'writeFile'
          ? { path: file }
          : api === 'editFile'
            ? { file_path: file }
            : { items: [{ oldPath: file, newPath: target }] };
      const input = await authorize(api, args);
      const replaced = path.join(root, 'other');
      await writeFile(replaced, 'original');
      await rename(replaced, file);
      const touch = vi.fn();
      await expect(withDeviceDirectory(api, input, touch)).rejects.toThrow('File version changed');
      expect(touch).not.toHaveBeenCalled();
      expect(await inspect(api, args)).not.toEqual({
        resourceVersion: input.__loopDirectory.resourceVersion,
      });
      expect(await readFile(file, 'utf8')).toBe('original');
    },
  );
  it('binds the destination of every move and rejects all of them if one changed', async () => {
    const extra = path.join(root, 'also');
    const output = path.join(root, 'output');
    await writeFile(extra, 'input');
    const input = await authorize('moveFiles', {
      items: [
        { oldPath: file, newPath: target },
        { oldPath: extra, newPath: output },
      ],
    });
    await writeFile(output, 'someone else');
    const touch = vi.fn();
    await expect(withDeviceDirectory('moveFiles', input, touch)).rejects.toThrow(
      'File version changed',
    );
    expect(touch).not.toHaveBeenCalled();
    expect(await readFile(file, 'utf8')).toBe('original');
  });
  it('will not overwrite a newly created file, even after entering the callback', async () => {
    const input = await authorize('writeFile', { path: target });
    const result = await withDeviceDirectory('writeFile', input, async (args) => {
      await writeFile(target, 'concurrent');
      return writeLocalFile({ path: String(args.path), content: 'new' });
    });
    expect(result.success).toBe(false);
    expect(await readFile(target, 'utf8')).toBe('concurrent');
    expect(await checkFileMutation(target)).toBeUndefined();
  });
  it('checks existing files again when a queued write begins', async () => {
    const input = await authorize('writeFile', { path: file });
    const result = await withDeviceDirectory('writeFile', input, async (args) => {
      await writeFile(file, 'new data');
      return writeLocalFile({ path: String(args.path), content: 'clobber' });
    });
    expect(result.success).toBe(false);
    expect(await readFile(file, 'utf8')).toBe('new data');
  });
  it('supports newly created files, edits and moves with a fresh version for each', async () => {
    const args = await authorize('writeFile', { path: target });
    const result = await withDeviceDirectory('writeFile', args, async (item) =>
      writeLocalFile({ path: String(item.path), content: 'hello' }),
    );
    expect(result.success).toBe(true);
    await expect(withDeviceDirectory('writeFile', args, vi.fn())).rejects.toThrow(
      'File version changed',
    );
    const edit = await authorize('editFile', { file_path: target });
    const edited = await withDeviceDirectory('editFile', edit, async (item) =>
      editLocalFile({
        file_path: String(item.file_path),
        old_string: 'hello',
        new_string: 'world',
      }),
    );
    expect(edited.success).toBe(true);
    const after = path.join(root, 'moved.txt');
    const move = await authorize('moveFiles', { items: [{ oldPath: target, newPath: after }] });
    const moved = await withDeviceDirectory('moveFiles', move, async (item) =>
      moveLocalFiles({ items: item.items as { oldPath: string; newPath: string }[] }),
    );
    expect(moved[0].success).toBe(true);
    expect(await readFile(after, 'utf8')).toBe('world');
  });
  it('exposes only the opaque digest and rejects unexpected query fields or aliases', async () => {
    const bad = path.join(root, 'alias');
    await symlink(file, bad);
    await Promise.all(
      [
        inspect('runCommand', { path: file }),
        inspect('writeFile', { path: file, content: 'ignored' }),
        inspect('writeFile', { path: bad }),
        inspect('writeFile', { path: path.join(root, '..', 'outer.txt') }),
        inspect('writeFile', { path: 'x'.repeat(4097) }),
        inspect('moveFiles', {
          items: Array.from({ length: 33 }, () => ({ oldPath: file, newPath: target })),
        }),
      ].map((request) => expect(request).rejects.toThrow('approved working directory')),
    );
  });
  it('requires a signed route file grant and keeps existing unbound local dispatch unchanged', async () => {
    expect(() => assertFileGrant('writeFile', { path: file })).toThrow('File version changed');
    expect(() =>
      assertFileGrant('moveFiles', { __loopDirectory: { resourceVersion: 'forged' } }),
    ).toThrow('File version changed');
    expect(() => assertFileGrant('readFile', {})).not.toThrow();
    await expect(
      withDeviceDirectory('writeFile', { __loopDirectory: grant(), path: file }, vi.fn()),
    ).rejects.toThrow('File version changed');
    const execute = vi.fn().mockResolvedValue('legacy');
    expect(await withDeviceDirectory('writeFile', { path: file }, execute)).toBe('legacy');
  });
});
