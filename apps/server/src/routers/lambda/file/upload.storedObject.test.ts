// @vitest-environment node
import { MAX_UPLOAD_FILE_SIZE, UPLOAD_FILE_SIZE_LIMIT_ERROR_MESSAGE } from '@lobechat/const';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { uploadRouter } from './upload';

const mocks = vi.hoisted(() => {
  const transaction = {};
  return {
    businessFileUploadCheck: vi.fn(),
    checkHash: vi.fn(),
    create: vi.fn(),
    findById: vi.fn(),
    findLatest: vi.fn(),
    getFileMetadata: vi.fn(),
    serverDB: {
      transaction: vi.fn(async (callback: (trx: unknown) => unknown) => callback(transaction)),
    },
    transaction,
  };
});

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => mocks.serverDB) }));
vi.mock('@/business/server/lambda-routers/file', () => ({
  businessFileUploadCheck: mocks.businessFileUploadCheck,
}));
vi.mock('@/database/models/asyncTask', () => ({ AsyncTaskModel: vi.fn() }));
vi.mock('@/database/models/chunk', () => ({ ChunkModel: vi.fn() }));
vi.mock('@/database/models/document', () => ({ DocumentModel: vi.fn() }));
vi.mock('@/database/models/knowledgeBase', () => ({ KnowledgeBaseModel: vi.fn() }));
vi.mock('@/database/repositories/knowledge', () => ({ KnowledgeRepo: vi.fn() }));
vi.mock('@/server/services/document', () => ({ DocumentService: vi.fn() }));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { checkHash: mocks.checkHash, create: mocks.create, findById: mocks.findById };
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
    return { findLatest: mocks.findLatest, hasAnyLiveSession: vi.fn().mockResolvedValue(false) };
  }),
}));

const upload = (overrides: Record<string, unknown> = {}) => ({
  fileType: 'text/plain',
  hash: 'test-hash',
  metadata: {},
  name: 'test.txt',
  size: 100,
  url: 'files/stored.txt',
  ...overrides,
});

/** What S3 reports for a key with no object behind it. */
const missingObject = () => Object.assign(new Error('NotFound'), { name: 'NotFound' });

const caller = () =>
  uploadRouter.createCaller({ userId: 'user-1' } as Parameters<
    typeof uploadRouter.createCaller
  >[0]);

/** The caller's own finalized upload of `files/stored.txt`, filed under `fileHash`. */
const mockSettledUpload = (fileHash: string) => {
  mocks.findLatest.mockResolvedValue({
    fileId: 'settled-file-id',
    pathname: 'files/stored.txt',
    status: 'settled',
  });
  mocks.findById.mockResolvedValue({ fileHash, id: 'settled-file-id', url: 'files/stored.txt' });
};

/**
 * `createFile` without an active upload session: a pathname nothing reserved, or one whose
 * session already settled. A stored object reached this way can only be filed under the hash
 * it is already known by.
 */
describe('uploadRouter.createFile for a stored object outside an upload session', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.create.mockResolvedValue({ id: 'new-file-id' });
    mocks.findLatest.mockResolvedValue(undefined);
    mocks.getFileMetadata.mockResolvedValue({ contentLength: 100 });
  });

  describe('which hash the object is filed under', () => {
    // ROOT CAUSE:
    // Without an upload session, any stored pathname could be filed under a new hash.
    // Removing that row found no other file with the hash and released the object,
    // although files under its real hash still used it.
    it('rejects a hash that does not resolve to the object', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });

      await expect(caller().createFile(upload())).rejects.toMatchObject({
        code: 'CONFLICT',
        message: 'Upload pathname is already in use',
      });

      expect(mocks.getFileMetadata).toHaveBeenCalledWith('files/stored.txt');
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.businessFileUploadCheck).not.toHaveBeenCalled();
    });

    it('rejects a hash that resolves to another object', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/other.txt' });

      await expect(caller().createFile(upload())).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(mocks.create).not.toHaveBeenCalled();
    });

    it("rejects re-filing the caller's settled upload under another hash", async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });
      mockSettledUpload('original-hash');

      await expect(caller().createFile(upload())).rejects.toMatchObject({ code: 'CONFLICT' });

      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('files the object again under the hash that resolves to it', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/stored.txt' });

      await caller().createFile(upload());

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ fileHash: 'test-hash', url: 'files/stored.txt' }),
        false,
        mocks.transaction,
      );
    });

    it("files the caller's settled upload again under its own hash", async () => {
      // The hash may resolve elsewhere when the same bytes were uploaded twice concurrently.
      mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/other.txt' });
      mockSettledUpload('test-hash');

      await caller().createFile(upload({ name: 'renamed.txt' }));

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ fileHash: 'test-hash', url: 'files/stored.txt' }),
        false,
        mocks.transaction,
      );
    });

    it('files a pathname with no stored object behind it', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });
      mocks.getFileMetadata.mockRejectedValue(missingObject());

      await caller().createFile(upload({ url: 'files/missing.txt' }));

      // Nothing was measured, so the declared size is what the business check charges.
      expect(mocks.businessFileUploadCheck).toHaveBeenCalledWith(
        expect.objectContaining({ actualSize: 100, transaction: mocks.transaction }),
      );
      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ size: 100, url: 'files/missing.txt' }),
        true,
        mocks.transaction,
      );
    });

    it('rejects a pathname whose stored object could not be probed', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });
      mocks.getFileMetadata.mockRejectedValue(
        Object.assign(new Error('Access Denied'), { name: 'AccessDenied' }),
      );

      await expect(caller().createFile(upload())).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
      });

      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('files an external URL, which is not a storage key', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });
      mocks.getFileMetadata.mockRejectedValue(
        Object.assign(new Error('Access Denied'), { name: 'AccessDenied' }),
      );

      await caller().createFile(upload({ url: 'https://example.com/report.pdf' }));

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://example.com/report.pdf' }),
        true,
        mocks.transaction,
      );
    });
  });

  describe('the recorded size', () => {
    beforeEach(() => {
      mocks.checkHash.mockResolvedValue({ isExist: true, url: 'files/stored.txt' });
    });

    it('uses the stored size instead of the declared one', async () => {
      mocks.getFileMetadata.mockResolvedValue({ contentLength: 5000 });

      await caller().createFile(upload({ size: 100 }));

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ size: 5000 }),
        false,
        mocks.transaction,
      );
    });

    it('keeps the declared size when the stored size is empty', async () => {
      mocks.getFileMetadata.mockResolvedValue({ contentLength: 0 });

      await caller().createFile(upload());

      expect(mocks.create).toHaveBeenCalledWith(
        expect.objectContaining({ size: 100 }),
        false,
        mocks.transaction,
      );
    });

    it('rejects a stored object larger than the database size range', async () => {
      mocks.getFileMetadata.mockResolvedValue({ contentLength: MAX_UPLOAD_FILE_SIZE + 1 });

      await expect(caller().createFile(upload())).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
        message: UPLOAD_FILE_SIZE_LIMIT_ERROR_MESSAGE,
      });

      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.businessFileUploadCheck).not.toHaveBeenCalled();
    });

    it('rejects a negative size when the stored size does not replace it', async () => {
      mocks.getFileMetadata.mockResolvedValue({ contentLength: -1 });

      await expect(caller().createFile(upload({ size: -1 }))).rejects.toThrow(
        'File size cannot be negative',
      );

      expect(mocks.businessFileUploadCheck).toHaveBeenCalledWith(
        expect.objectContaining({ actualSize: -1 }),
      );
      expect(mocks.create).not.toHaveBeenCalled();
    });

    it('rejects a negative declared size for a pathname with no stored object', async () => {
      mocks.checkHash.mockResolvedValue({ isExist: false });
      mocks.getFileMetadata.mockRejectedValue(missingObject());

      await expect(caller().createFile(upload({ size: -1 }))).rejects.toThrow(
        'File size cannot be negative',
      );

      expect(mocks.create).not.toHaveBeenCalled();
    });
  });
});
