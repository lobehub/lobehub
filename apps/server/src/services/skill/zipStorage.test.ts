// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseSkillZips, storeSkillZip } from './zipStorage';

const mocks = vi.hoisted(() => ({
  deleteFiles: vi.fn(),
  env: { REMOVE_GLOBAL_FILE: true },
  releaseUnused: vi.fn(),
  reserve: vi.fn(),
  uploadBuffer: vi.fn(),
}));

vi.mock('@/config/db', () => ({ serverDBEnv: mocks.env }));
vi.mock('@/database/repositories/skillZip', () => ({
  SkillZipRepository: class {
    releaseUnused = mocks.releaseUnused;
    reserve = mocks.reserve;
  },
}));
vi.mock('../file', () => ({
  FileService: class {
    deleteFiles = mocks.deleteFiles;
    uploadBuffer = mocks.uploadBuffer;
  },
}));

const owner = { db: {} as LobeChatDatabase, userId: 'user' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.REMOVE_GLOBAL_FILE = true;
});

describe('skill zip storage', () => {
  it('reserves the package, then uploads it to the key the row points at', async () => {
    mocks.reserve.mockResolvedValue('skills/source_files/parent/helper.zip');
    await storeSkillZip(owner, 'hash', new Uint8Array([1, 2]));

    expect(mocks.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ hashId: 'hash', size: 2, url: 'skills/zip/hash.zip' }),
    );
    expect(mocks.uploadBuffer).toHaveBeenCalledWith(
      'skills/source_files/parent/helper.zip',
      expect.any(Buffer),
      'application/zip',
    );
    expect(mocks.reserve.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.uploadBuffer.mock.invocationCallOrder[0],
    );
  });

  it('deletes the objects of released packages', async () => {
    mocks.releaseUnused.mockImplementation((_hashes, deleteObjects) => deleteObjects(['key']));

    await releaseSkillZips(owner, ['hash']);

    expect(mocks.deleteFiles).toHaveBeenCalledWith(['key']);
  });

  it('names the objects storage refused to delete, so their rows are kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed: string[][] = [];
    mocks.releaseUnused.mockImplementation(async (_hashes, deleteObjects) => {
      failed.push(await deleteObjects(['a', 'b', 'c']));
    });

    mocks.deleteFiles.mockResolvedValueOnce({ Deleted: [{ Key: 'a' }] });
    await releaseSkillZips(owner, ['hash']);
    mocks.deleteFiles.mockResolvedValueOnce({
      Errors: [
        { Code: 'AccessDenied', Key: 'b' },
        { Code: 'NoSuchKey', Key: 'c' },
      ],
    });
    await releaseSkillZips(owner, ['hash']);
    mocks.deleteFiles.mockResolvedValueOnce({ Errors: [{ Code: 'InternalError' }] });
    await releaseSkillZips(owner, ['hash']);

    expect(failed).toEqual([[], ['b'], ['a', 'b', 'c']]);
  });

  it('keeps stored objects when the deployment opts out of removing them', async () => {
    mocks.env.REMOVE_GLOBAL_FILE = false;
    await releaseSkillZips(owner, ['hash']);
    expect(mocks.releaseUnused).not.toHaveBeenCalled();
  });

  it('does not fail the write that dropped the versions', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.releaseUnused.mockRejectedValue(new Error('storage down'));

    await expect(releaseSkillZips(owner, ['hash'])).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
