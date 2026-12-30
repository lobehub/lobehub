// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => {
  const transaction = {};
  return {
    checkHash: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    findLatest: vi.fn(),
    getFileMetadata: vi.fn(),
    hasAnyLiveSession: vi.fn(),
    serverDB: {
      transaction: vi.fn(async (callback: (trx: unknown) => unknown) => callback(transaction)),
    },
    transaction,
    updateGlobalFile: vi.fn(),
  };
});

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => mocks.serverDB) }));
vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileUploadCheck: vi.fn(),
}));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: vi.fn() }));
vi.mock('@/database/repositories/knowledge', () => ({ KnowledgeRepo: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return {
      checkHash: mocks.checkHash,
      create: mocks.create,
      findById: mocks.findById,
      updateGlobalFile: mocks.updateGlobalFile,
    };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      getFileAccessUrl: vi.fn(async ({ id }: { id: string }) => `https://lobehub.com/f/${id}`),
      getFileMetadata: mocks.getFileMetadata,
    };
  }),
}));
vi.mock('@/server/services/fileUpload', () => ({
  FileUploadService: vi.fn(function () {
    return { findLatest: mocks.findLatest, hasAnyLiveSession: mocks.hasAnyLiveSession };
  }),
}));

const upload = {
  fileType: 'text/plain',
  hash: 'test-hash',
  metadata: {},
  name: 'test.txt',
  size: 100,
  url: 'files/test.txt',
};

const caller = () =>
  uploadRouter.createCaller({ userId: 'user-1' } as Parameters<
    typeof uploadRouter.createCaller
  >[0]);

/**
 * A storage key becomes a file of the caller only through the caller's own
 * upload session for it, or through the `checkFileHash` dedup hand-off.
 */
describe('uploadRouter.createFile pathname ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.checkHash.mockResolvedValue({ isExist: false });
    mocks.create.mockResolvedValue({ id: 'new-file-id' });
    mocks.findLatest.mockResolvedValue(undefined);
    mocks.getFileMetadata.mockResolvedValue({ contentLength: 100 });
    mocks.hasAnyLiveSession.mockResolvedValue(false);
  });

  it('rejects a pathname reserved by another upload owner', async () => {
    mocks.hasAnyLiveSession.mockResolvedValue(true);

    await expect(caller().createFile(upload)).rejects.toMatchObject({ code: 'CONFLICT' });

    expect(mocks.getFileMetadata).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects a pathname the caller never uploaded', async () => {
    await expect(
      caller().createFile({ ...upload, url: 'files/other-user.txt' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mocks.getFileMetadata).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.updateGlobalFile).not.toHaveBeenCalled();
  });

  it('rejects a full storage URL the caller never uploaded', async () => {
    await expect(
      caller().createFile({ ...upload, url: 'https://bucket.example.com/files/other-user.txt' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects a pathname the named hash does not map to', async () => {
    mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/known.txt' });

    await expect(
      caller().createFile({ ...upload, url: 'files/other-user.txt' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('rejects a pathname without an upload session when no hash is named', async () => {
    mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/test.txt' });
    const { hash: _hash, ...withoutHash } = upload;

    // The input refuses a hashless upload before any ownership check runs.
    await expect(caller().createFile(withoutHash as typeof upload)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });

    expect(mocks.create).not.toHaveBeenCalled();
  });

  it('records the existing object of a deduplicated upload', async () => {
    mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/test.txt' });

    await expect(caller().createFile(upload)).resolves.toEqual({
      id: 'new-file-id',
      url: 'https://lobehub.com/f/new-file-id',
    });

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ fileHash: 'test-hash', url: 'files/test.txt' }),
      false,
      mocks.transaction,
    );
  });

  it("records a pathname from the caller's own settled upload under its hash", async () => {
    mocks.findLatest.mockResolvedValue({ fileId: 'settled-file-id', status: 'settled' });
    mocks.findById.mockResolvedValue({ fileHash: 'test-hash', id: 'settled-file-id' });

    await caller().createFile(upload);

    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'files/test.txt' }),
      true,
      mocks.transaction,
    );
  });

  describe("the caller's own settled upload under another hash", () => {
    // ROOT CAUSE:
    // A settled session let its owner file the same object again under any hash.
    // Removing a file releases its object once no other file shares its hash, so
    // removing that row dropped an object that files deduplicated onto it, under
    // its real hash, still used.
    it('rejects a hash the settled file was not recorded under', async () => {
      mocks.findLatest.mockResolvedValue({ fileId: 'settled-file-id', status: 'settled' });
      mocks.findById.mockResolvedValue({ fileHash: 'original-hash', id: 'settled-file-id' });

      await expect(caller().createFile(upload)).rejects.toMatchObject({ code: 'FORBIDDEN' });

      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('rejects any hash once the settled file was removed', async () => {
      mocks.findLatest.mockResolvedValue({ fileId: null, status: 'settled' });

      await expect(caller().createFile(upload)).rejects.toMatchObject({ code: 'FORBIDDEN' });

      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('still records a deduplicated upload of the object', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/test.txt' });
      mocks.findLatest.mockResolvedValue({ fileId: null, status: 'settled' });

      await caller().createFile(upload);

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ fileHash: 'test-hash', url: 'files/test.txt' }),
        false,
        mocks.transaction,
      );
    });
  });
});
