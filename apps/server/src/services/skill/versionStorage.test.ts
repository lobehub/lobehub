// @vitest-environment node
import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { releaseSkillVersions, storeSkillZip } from './versionStorage';

const mocks = vi.hoisted(() => ({
  deleteFiles: vi.fn(),
  findSupersededFiles: vi.fn(),
  env: { REMOVE_GLOBAL_FILE: true },
  releaseUnusedZips: vi.fn(),
  reserve: vi.fn(),
  uploadBuffer: vi.fn(),
}));

vi.mock('@/config/db', () => ({ serverDBEnv: mocks.env }));
vi.mock('@/database/repositories/skillStorage', () => ({
  SkillStorageRepository: class {
    findSupersededFiles = mocks.findSupersededFiles;
    releaseUnusedZips = mocks.releaseUnusedZips;
    reserve = mocks.reserve;
  },
}));
vi.mock('../file', () => ({
  FileService: class {
    deleteFiles = mocks.deleteFiles;
    uploadBuffer = mocks.uploadBuffer;
  },
}));

const dropped = [{ resources: null, zipFileHash: 'hash' }];
const owner = { db: {} as LobeChatDatabase, userId: 'user' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.REMOVE_GLOBAL_FILE = true;
  mocks.findSupersededFiles.mockResolvedValue([]);
});

describe('skill version storage', () => {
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
    mocks.releaseUnusedZips.mockImplementation((_hashes, deleteObjects) => deleteObjects(['key']));

    await releaseSkillVersions(owner, dropped);

    expect(mocks.deleteFiles).toHaveBeenCalledWith(['key']);
  });

  it('still releases the packages when deleting the file copies fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.findSupersededFiles.mockResolvedValue(['copy']);
    mocks.deleteFiles.mockRejectedValueOnce(new Error('storage down'));

    await releaseSkillVersions(owner, dropped);

    expect(mocks.deleteFiles).toHaveBeenCalledWith(['copy']);
    expect(mocks.releaseUnusedZips).toHaveBeenCalledWith(['hash'], expect.any(Function));
  });

  it('names the objects storage refused to delete, so their rows are kept', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const failed: string[][] = [];
    mocks.releaseUnusedZips.mockImplementation(async (_hashes, deleteObjects) => {
      failed.push(await deleteObjects(['a', 'b', 'c']));
    });

    mocks.deleteFiles.mockResolvedValueOnce({ Deleted: [{ Key: 'a' }] });
    await releaseSkillVersions(owner, dropped);
    mocks.deleteFiles.mockResolvedValueOnce({
      Errors: [
        { Code: 'AccessDenied', Key: 'b' },
        { Code: 'NoSuchKey', Key: 'c' },
      ],
    });
    await releaseSkillVersions(owner, dropped);
    mocks.deleteFiles.mockResolvedValueOnce({ Errors: [{ Code: 'InternalError' }] });
    await releaseSkillVersions(owner, dropped);

    expect(failed).toEqual([[], ['b'], ['a', 'b', 'c']]);
  });

  it('keeps stored objects when the deployment opts out of removing them', async () => {
    mocks.env.REMOVE_GLOBAL_FILE = false;
    await releaseSkillVersions(owner, dropped);
    expect(mocks.releaseUnusedZips).not.toHaveBeenCalled();
  });

  it('does not fail the write that dropped the versions', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.releaseUnusedZips.mockRejectedValue(new Error('storage down'));

    await expect(releaseSkillVersions(owner, dropped)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});
