import { agentShareFileAccessScope } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileModel } from '@/database/models/file';
import { TempFileManager } from '@/server/utils/tempFileManager';
import { FileSource } from '@/types/files';

import { FileService } from '../index';

vi.mock('@/config/db', () => ({
  serverDBEnv: {
    REMOVE_GLOBAL_FILE: false,
  },
}));

vi.mock('@/envs/app', () => ({
  appEnv: {
    APP_URL: 'https://lobehub.com',
  },
}));

vi.mock('../impls', () => ({
  createFileServiceModule: () => ({
    deleteFile: vi.fn(),
    deleteFiles: vi.fn(),
    getFileContent: vi.fn(),
    getFileByteArray: vi.fn(),
    getFileMetadata: vi.fn(),
    createPreSignedUpload: vi.fn(),
    createPreSignedUrl: vi.fn(),
    createPreSignedUrlForPreview: vi.fn(),
    createCachedPreSignedUrlForPreview: vi.fn(),
    uploadContent: vi.fn(),
    getFullFileUrl: vi.fn(),
    getKeyFromFullUrl: vi.fn(),
    uploadBuffer: vi.fn(),
    uploadMedia: vi.fn(),
  }),
}));

vi.mock('@/database/models/file');

vi.mock('@/server/utils/tempFileManager');

vi.mock('@/utils/uuid', () => ({
  nanoid: () => 'test-id',
}));

describe('FileService', () => {
  let service: FileService;
  const recordTx = { name: 'record-tx' };
  const mockDb = { transaction: (run: (tx: unknown) => unknown) => run(recordTx) } as any;
  const mockUserId = 'test-user';
  let mockFileModel: any;
  let mockTempManager: any;
  let consoleErrorSpy: any;

  beforeEach(() => {
    mockFileModel = {
      delete: vi.fn(),
      deleteUnreferenced: vi.fn(),
      findById: vi.fn(),
      updateGlobalFile: vi.fn(),
    };
    mockTempManager = {
      writeTempFile: vi.fn(),
      cleanup: vi.fn(),
    };
    vi.mocked(FileModel).mockImplementation(function () {
      return mockFileModel;
    });
    vi.mocked(TempFileManager).mockImplementation(function () {
      return mockTempManager;
    });

    // Mock console.error to test error logging
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(function () {});

    service = new FileService(mockDb, mockUserId);
  });

  afterEach(() => {
    vi.clearAllMocks();
    consoleErrorSpy?.mockRestore();
  });

  it('scopes FileModel to workspace when workspaceId is provided', () => {
    vi.clearAllMocks();

    new FileService(mockDb, mockUserId, 'workspace-1');

    expect(FileModel).toHaveBeenCalledWith(mockDb, mockUserId, 'workspace-1');
  });

  /** @example Shared blobs survive cleanup; exclusively owned blobs are removed. */
  it('deletes storage only when reference-safe cleanup returns the file', async () => {
    mockFileModel.deleteUnreferenced
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ id: 'exclusive', url: 'files/exclusive.pdf' });
    await service.removeUnreferencedFile('shared', FileSource.AgentDocument);
    /** @example A shared object is not removed. */
    expect(service['impl'].deleteFile).not.toHaveBeenCalled();
    await service.removeUnreferencedFile('exclusive', FileSource.AgentDocument);
    /** @example The exclusive object's key is removed after DB cleanup. */
    expect(service['impl'].deleteFile).toHaveBeenCalledWith('files/exclusive.pdf');
  });

  describe('downloadFileToLocal', () => {
    const mockFile = {
      id: 'test-file-id',
      name: 'test.txt',
      url: 'test-url',
    };

    it('should throw error if file not found', async () => {
      mockFileModel.findById.mockResolvedValue(undefined);

      await expect(service.downloadFileToLocal('test-file-id')).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File not found' }),
      );
    });

    it('should throw error if file content is empty', async () => {
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(undefined as any);

      await expect(service.downloadFileToLocal('test-file-id')).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File content is empty' }),
      );
    });

    it('should delete file from db and throw error if file not found in storage', async () => {
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockRejectedValue({ Code: 'NoSuchKey' });

      await expect(service.downloadFileToLocal('test-file-id')).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File not found' }),
      );

      expect(mockFileModel.delete).toHaveBeenCalledWith('test-file-id', {
        accessScope: { type: 'ordinary' },
        removeGlobalFile: false,
      });
    });

    it('should log error and rethrow for non-NoSuchKey errors', async () => {
      const originalError = new Error('Network error');
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockRejectedValue(originalError);

      await expect(service.downloadFileToLocal('test-file-id')).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File content is empty' }),
      );

      // 验证错误被记录到控制台
      expect(consoleErrorSpy).toHaveBeenCalledWith(originalError);
      // 验证没有调用删除操作（因为不是NoSuchKey错误）
      expect(mockFileModel.delete).not.toHaveBeenCalled();
    });

    it('should handle getFileByteArray returning null content', async () => {
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(null as any);

      await expect(service.downloadFileToLocal('test-file-id')).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File content is empty' }),
      );
    });

    it('should successfully download file to local', async () => {
      const mockContent = new Uint8Array([1, 2, 3]);
      const mockFilePath = '/tmp/test.txt';

      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(mockContent);
      mockTempManager.writeTempFile.mockResolvedValue(mockFilePath);

      const result = await service.downloadFileToLocal('test-file-id');

      expect(result).toEqual({
        cleanup: expect.any(Function),
        file: mockFile,
        filePath: mockFilePath,
      });

      expect(mockTempManager.writeTempFile).toHaveBeenCalledWith(mockContent, mockFile.name);
    });

    describe('maxBytes', () => {
      it('refuses by the stored size before any bytes are read', async () => {
        mockFileModel.findById.mockResolvedValue({ ...mockFile, size: 65 });

        await expect(
          service.downloadFileToLocal('test-file-id', undefined, { maxBytes: 64 }),
        ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });

        expect(service['impl'].getFileByteArray).not.toHaveBeenCalled();
        expect(mockTempManager.writeTempFile).not.toHaveBeenCalled();
      });

      it('refuses by the received bytes when the stored size understates them', async () => {
        mockFileModel.findById.mockResolvedValue({ ...mockFile, size: 3 });
        vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(new Uint8Array(65));

        await expect(
          service.downloadFileToLocal('test-file-id', undefined, { maxBytes: 64 }),
        ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });

        expect(mockTempManager.writeTempFile).not.toHaveBeenCalled();
      });

      it('keeps the access scope and downloads a file within the limit', async () => {
        const accessScope = agentShareFileAccessScope({
          shareId: 'share-1',
          visitorUserId: 'visitor-1',
        });
        mockFileModel.findById.mockResolvedValue({ ...mockFile, size: 3 });
        vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(new Uint8Array(3));
        mockTempManager.writeTempFile.mockResolvedValue('/tmp/test.txt');

        await service.downloadFileToLocal('test-file-id', accessScope, { maxBytes: 64 });

        expect(mockFileModel.findById).toHaveBeenCalledWith('test-file-id', { accessScope });
        expect(mockTempManager.writeTempFile).toHaveBeenCalled();
      });

      it('applies no limit unless one is passed (skill ZIP import keeps its own contract)', async () => {
        mockFileModel.findById.mockResolvedValue({ ...mockFile, size: 10 ** 9 });
        vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(new Uint8Array(3));
        mockTempManager.writeTempFile.mockResolvedValue('/tmp/test.txt');

        await expect(service.downloadFileToLocal('test-file-id')).resolves.toBeDefined();
      });
    });

    it('should resolve an agent-share file only through its provenance scope', async () => {
      const accessScope = agentShareFileAccessScope({
        shareId: 'share-1',
        visitorUserId: 'visitor-1',
      });
      const mockContent = new Uint8Array([1, 2, 3]);
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(mockContent);
      mockTempManager.writeTempFile.mockResolvedValue('/tmp/test.txt');

      await service.downloadFileToLocal('test-file-id', accessScope);

      expect(mockFileModel.findById).toHaveBeenCalledWith('test-file-id', { accessScope });
    });

    it('should use the scoped cleanup path when an agent-share object is missing', async () => {
      const accessScope = agentShareFileAccessScope({
        shareId: 'share-1',
        visitorUserId: 'visitor-1',
      });
      mockFileModel.findById.mockResolvedValue(mockFile);
      vi.mocked(service['impl'].getFileByteArray).mockRejectedValue({ Code: 'NoSuchKey' });

      await expect(service.downloadFileToLocal('test-file-id', accessScope)).rejects.toThrow(
        new TRPCError({ code: 'BAD_REQUEST', message: 'File not found' }),
      );

      expect(mockFileModel.delete).toHaveBeenCalledWith('test-file-id', {
        accessScope,
        removeGlobalFile: false,
      });
    });
  });

  it('removes the preview with the last MPEG-TS object in single and batch deletes', async () => {
    const preview = expect.stringMatching(/^video-previews\/[a-f0-9]{64}\.mp4$/);
    await service.deleteFile('files/lecture.ts');
    expect(service['impl'].deleteFiles).toHaveBeenCalledWith(['files/lecture.ts', preview]);
    await service.deleteFiles(['files/second.TS', 'notes.md']);
    expect(service['impl'].deleteFiles).toHaveBeenCalledWith([
      'files/second.TS',
      preview,
      'notes.md',
    ]);
  });

  it('should delegate deleteFile to implementation', async () => {
    const testKey = 'test-key';
    await service.deleteFile(testKey);

    expect(service['impl'].deleteFile).toHaveBeenCalledWith(testKey);
  });

  it('should delegate deleteFiles to implementation', async () => {
    const testKeys = ['key1', 'key2'];
    await service.deleteFiles(testKeys);

    expect(service['impl'].deleteFiles).toHaveBeenCalledWith(testKeys);
  });

  it('should delegate getFileContent to implementation', async () => {
    const testKey = 'test-key';
    const expectedContent = 'file content';
    vi.mocked(service['impl'].getFileContent).mockResolvedValue(expectedContent);

    const result = await service.getFileContent(testKey);

    expect(service['impl'].getFileContent).toHaveBeenCalledWith(testKey);
    expect(result).toBe(expectedContent);
  });

  it('should pass the preview byte bound to getFileContent', async () => {
    vi.mocked(service['impl'].getFileContent).mockResolvedValue('# Preview');

    await service.getFileContent('preview.md', 8192);

    expect(service['impl'].getFileContent).toHaveBeenCalledWith('preview.md', 8192);
  });

  it('should delegate getFileByteArray to implementation', async () => {
    const testKey = 'test-key';
    const expectedBytes = new Uint8Array([1, 2, 3]);
    vi.mocked(service['impl'].getFileByteArray).mockResolvedValue(expectedBytes);

    const result = await service.getFileByteArray(testKey);

    expect(service['impl'].getFileByteArray).toHaveBeenCalledWith(testKey);
    expect(result).toBe(expectedBytes);
  });

  it('should delegate createPreSignedUrl to implementation', async () => {
    const testKey = 'test-key';
    const expectedUrl = 'https://example.com/signed-url';
    vi.mocked(service['impl'].createPreSignedUrl).mockResolvedValue(expectedUrl);

    const result = await service.createPreSignedUrl(testKey);

    expect(service['impl'].createPreSignedUrl).toHaveBeenCalledWith(testKey);
    expect(result).toBe(expectedUrl);
  });

  it('should delegate createPreSignedUpload to implementation', async () => {
    const testKey = 'test-key';
    const expectedUpload = {
      headers: { 'x-amz-acl': 'public-read' },
      url: 'https://example.com/signed-url',
    };
    vi.mocked(service['impl'].createPreSignedUpload).mockResolvedValue(expectedUpload);

    const result = await service.createPreSignedUpload(testKey);

    expect(service['impl'].createPreSignedUpload).toHaveBeenCalledWith(testKey, undefined);
    expect(result).toBe(expectedUpload);
  });

  it('should delegate createPreSignedUrlForPreview to implementation', async () => {
    const testKey = 'test-key';
    const expiresIn = 3600;
    const expectedUrl = 'https://example.com/preview-url';
    vi.mocked(service['impl'].createPreSignedUrlForPreview).mockResolvedValue(expectedUrl);

    const result = await service.createPreSignedUrlForPreview(testKey, expiresIn);

    expect(service['impl'].createPreSignedUrlForPreview).toHaveBeenCalledWith(testKey, expiresIn);
    expect(result).toBe(expectedUrl);
  });

  it('should delegate createCachedPreSignedUrlForPreview to implementation', async () => {
    const testUrl = 'https://example.com/path/to/file.jpg';
    const expiresIn = 300;
    const expectedUrl = 'https://example.com/presigned-preview-url';
    vi.mocked(service['impl'].createCachedPreSignedUrlForPreview).mockResolvedValue(expectedUrl);

    const result = await service.createCachedPreSignedUrlForPreview(testUrl, expiresIn);

    expect(service['impl'].createCachedPreSignedUrlForPreview).toHaveBeenCalledWith(
      testUrl,
      expiresIn,
    );
    expect(result).toBe(expectedUrl);
  });

  it('should delegate uploadContent to implementation', async () => {
    const testPath = 'test-path';
    const testContent = 'test content';

    await service.uploadContent(testPath, testContent);

    expect(service['impl'].uploadContent).toHaveBeenCalledWith(testPath, testContent);
  });

  it('should return an empty URL for native document placeholders without accessing storage', async () => {
    vi.mocked(service['impl'].getFullFileUrl).mockResolvedValue(
      'https://example.com/invalid-object',
    );

    const result = await service.getFullFileUrl('internal://document/placeholder', 3600);

    expect(result).toBe('');
    expect(service['impl'].getFullFileUrl).not.toHaveBeenCalled();
  });

  it('should delegate getFullFileUrl to implementation', async () => {
    const testUrl = 'files/report.pdf';
    const expiresIn = 3600;
    const expectedUrl = 'https://example.com/full-url';
    vi.mocked(service['impl'].getFullFileUrl).mockResolvedValue(expectedUrl);

    const result = await service.getFullFileUrl(testUrl, expiresIn);

    expect(service['impl'].getFullFileUrl).toHaveBeenCalledWith(testUrl, expiresIn);
    expect(result).toBe(expectedUrl);
  });

  it('should delegate getKeyFromFullUrl to implementation', async () => {
    const testUrl = 'https://example.com/path/to/file.jpg';
    const expectedKey = 'path/to/file.jpg';
    vi.mocked(service['impl'].getKeyFromFullUrl).mockResolvedValue(expectedKey);

    const result = await service.getKeyFromFullUrl(testUrl);

    expect(service['impl'].getKeyFromFullUrl).toHaveBeenCalledWith(testUrl);
    expect(result).toBe(expectedKey);
  });

  it('should delegate uploadMedia to implementation', async () => {
    const testKey = 'test-key';
    const testBuffer = Buffer.from('test content');
    const expectedResult = { key: testKey };
    vi.mocked(service['impl'].uploadMedia).mockResolvedValue(expectedResult);

    const result = await service.uploadMedia(testKey, testBuffer);

    expect(service['impl'].uploadMedia).toHaveBeenCalledWith(testKey, testBuffer);
    expect(result).toBe(expectedResult);
  });

  describe('uploadBase64', () => {
    beforeEach(() => {
      mockFileModel.checkHash = vi.fn().mockResolvedValue({ isExist: false });
      mockFileModel.create = vi.fn().mockResolvedValue({ id: 'new-file-id' });
      vi.mocked(service['impl'].uploadMedia).mockResolvedValue({
        key: 'assets/generations/2026-06-19/generated.png',
      });
    });

    it('should write metadata compatible with UI upload path', async () => {
      await service.uploadBase64(
        Buffer.from('test content').toString('base64'),
        'assets/generations/2026-06-19/generated.png',
        { ref: { type: 'library' } },
      );

      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          metadata: expect.objectContaining({
            dirname: 'assets/generations/2026-06-19',
            filename: 'generated.png',
            path: 'assets/generations/2026-06-19/generated.png',
          }),
        }),
        expect.any(Boolean),
        recordTx,
      );
      // id comes from the schema's CSPRNG default, not a caller-minted value
      expect(mockFileModel.create.mock.calls[0][0]).not.toHaveProperty('id');
    });

    it('should use explicit file type for non-image base64 uploads', async () => {
      vi.mocked(service['impl'].uploadMedia).mockResolvedValue({
        key: 'files/mcp/audio/2026-07-07/voice.mp3',
      });

      await service.uploadBase64(
        Buffer.from('audio content').toString('base64'),
        'files/mcp/audio/2026-07-07/voice.mp3',
        { fileType: 'audio/mpeg', ref: { type: 'message' } },
      );

      expect(service['impl'].uploadMedia).toHaveBeenCalledWith(
        'files/mcp/audio/2026-07-07/voice.mp3',
        Buffer.from('audio content'),
      );
      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileType: 'audio/mpeg',
          metadata: expect.objectContaining({
            filename: 'voice.mp3',
            path: 'files/mcp/audio/2026-07-07/voice.mp3',
          }),
        }),
        expect.any(Boolean),
        recordTx,
      );
    });
  });

  describe('uploadFromBuffer', () => {
    beforeEach(() => {
      mockFileModel.checkHash = vi.fn().mockResolvedValue({ isExist: false });
      mockFileModel.create = vi.fn().mockResolvedValue({ id: 'new-file-id' });
      vi.mocked(service['impl'].uploadBuffer).mockResolvedValue({
        key: 'files/test-user/abc/file.pdf',
      });
    });

    it('should upload buffer with explicit content type', async () => {
      const content = Buffer.from('hello world');

      const result = await service.uploadFromBuffer(
        content,
        'application/pdf',
        'files/test-user/abc/report.pdf',
        undefined,
        { ref: { type: 'library' } },
      );

      expect(result.fileId).toBe('new-file-id');
      // Must use uploadBuffer (explicit content type), not uploadMedia (infers from extension)
      expect(service['impl'].uploadBuffer).toHaveBeenCalledWith(
        'files/test-user/abc/report.pdf',
        content,
        'application/pdf',
        undefined,
      );
    });

    it('records upload metadata and a nonempty content hash', async () => {
      const content = Buffer.from('test content');

      await service.uploadFromBuffer(
        content,
        'text/plain',
        'files/test-user/abc/test.txt',
        undefined,
        { ref: { type: 'library' } },
      );

      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: expect.any(String),
          metadata: expect.objectContaining({
            dirname: 'files/test-user/abc',
            filename: 'test.txt',
            path: 'files/test-user/abc/test.txt',
          }),
        }),
        expect.any(Boolean),
        expect.anything(),
      );

      expect(mockFileModel.checkHash).toHaveBeenCalled();
      const createdRecord = mockFileModel.create.mock.calls[0][0];
      expect(createdRecord.fileHash.length).toBeGreaterThan(0);
      // id comes from the schema's CSPRNG default, not a caller-minted value
      expect(createdRecord).not.toHaveProperty('id');
    });

    it('preserves private visibility and page-editor source for rehosted images', async () => {
      const beforeRecord = vi.fn();
      await service.uploadFromBuffer(
        Buffer.from('image'),
        'image/png',
        'images/test.png',
        beforeRecord,
        {
          ref: { type: 'document' },
          source: FileSource.PageEditor,
          visibility: 'private',
        },
      );
      expect(beforeRecord).toHaveBeenCalled();
      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ref: { type: 'document' },
          source: 'page-editor',
          visibility: 'private',
        }),
        expect.any(Boolean),
        expect.anything(),
      );
    });

    /**
     * 2026-11-02: a page-editor paste sent 78 `rehostImage` calls in one batch. Each held a pool
     * connection while waiting on the owner's row lock, and the lock holder's `checkHash` waited
     * for an 11th connection on the default 10-connection pool, so the instance hung until it
     * timed out. Every globalFiles query of the record step must run on the transaction.
     */
    it('runs the globalFiles queries on the record transaction, not the shared pool', async () => {
      const tx = { name: 'record-tx' };
      const txDb = { transaction: (run: (trx: unknown) => unknown) => run(tx) } as any;
      const txService = new FileService(txDb, mockUserId);
      vi.mocked(txService['impl'].uploadBuffer).mockResolvedValue({ key: 'images/new.png' });
      vi.mocked(txService['impl'].getFileMetadata).mockRejectedValue(new Error('NoSuchKey'));
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'images/old.png' });

      await txService.uploadFromBuffer(
        Buffer.from('image'),
        'image/png',
        'images/new.png',
        undefined,
        { ref: { type: 'library' } },
      );

      expect(mockFileModel.checkHash).toHaveBeenCalledWith(expect.any(String), tx);
      expect(mockFileModel.updateGlobalFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ url: 'images/new.png' }),
        tx,
      );
      expect(mockFileModel.create).toHaveBeenCalledWith(expect.anything(), false, tx);
    });
  });

  describe('createFileRecord', () => {
    beforeEach(() => {
      mockFileModel.checkHash = vi.fn();
      mockFileModel.create = vi.fn();
    });

    it('should return proxy URL format ${APP_URL}/f/:id', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: false });
      mockFileModel.create.mockResolvedValue({ id: 'new-file-id' });

      const result = await service.createFileRecord({
        fileHash: 'test-hash',
        fileType: 'image/png',
        name: 'test.png',
        size: 1024,
        url: 'files/test.png',
        ref: { type: 'library' },
      });

      expect(result).toEqual({
        fileId: 'new-file-id',
        url: 'https://lobehub.com/f/new-file-id',
      });
    });

    // The file id is the `/f/:id` access secret, so it must come from the schema's CSPRNG
    // default (`idGenerator('files')`), never from a caller-chosen value.
    it('leaves the file id to the schema default', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true });
      mockFileModel.create.mockResolvedValue({ id: 'generated-id' });

      await service.createFileRecord({
        fileHash: 'test-hash',
        fileType: 'image/png',
        name: 'test.png',
        size: 1024,
        url: 'files/test.png',
        ref: { type: 'library' },
      });

      expect(mockFileModel.create.mock.calls[0][0]).not.toHaveProperty('id');
    });

    it('should insert to global files when hash does not exist', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: false });
      mockFileModel.create.mockResolvedValue({ id: 'file-id' });

      await service.createFileRecord({
        fileHash: 'new-hash',
        fileType: 'text/plain',
        name: 'test.txt',
        size: 100,
        url: 'files/test.txt',
        ref: { type: 'library' },
      });

      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: 'new-hash',
        }),
        true, // insertToGlobalFiles = true when hash doesn't exist
        recordTx,
      );
    });

    it('should not insert to global files when hash already exists', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'files/test.txt' });
      mockFileModel.create.mockResolvedValue({ id: 'file-id' });

      await service.createFileRecord({
        fileHash: 'existing-hash',
        fileType: 'text/plain',
        name: 'test.txt',
        size: 100,
        url: 'files/test.txt',
        ref: { type: 'library' },
      });

      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: 'existing-hash',
        }),
        false, // insertToGlobalFiles = false when hash exists
        recordTx,
      );
      expect(mockFileModel.updateGlobalFile).not.toHaveBeenCalled();
    });

    it('should update global file metadata when an existing hash points to a missing object', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'old/path.txt' });
      mockFileModel.create.mockResolvedValue({ id: 'file-id' });
      vi.mocked(service['impl'].getFileMetadata).mockRejectedValue(new Error('NoSuchKey'));
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(function () {});

      await service.createFileRecord({
        fileHash: 'existing-hash',
        fileType: 'text/plain',
        metadata: { dirname: 'new', filename: 'test.txt', path: 'new/path.txt' },
        name: 'test.txt',
        size: 100,
        url: 'new/path.txt',
        ref: { type: 'library' },
      });

      expect(mockFileModel.updateGlobalFile).toHaveBeenCalledWith(
        'existing-hash',
        {
          metadata: { dirname: 'new', filename: 'test.txt', path: 'new/path.txt' },
          url: 'new/path.txt',
        },
        recordTx,
      );
      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: 'existing-hash',
          url: 'new/path.txt',
        }),
        false,
        recordTx,
      );
      consoleSpy.mockRestore();
    });

    it('should keep global file metadata when the existing hash object is still available', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'old/path.txt' });
      mockFileModel.create.mockResolvedValue({ id: 'file-id' });
      vi.mocked(service['impl'].getFileMetadata).mockResolvedValue({
        contentLength: 100,
        contentType: 'text/plain',
      });

      await service.createFileRecord({
        fileHash: 'existing-hash',
        fileType: 'text/plain',
        metadata: { dirname: 'new', filename: 'test.txt', path: 'new/path.txt' },
        name: 'test.txt',
        size: 100,
        url: 'new/path.txt',
        ref: { type: 'library' },
      });

      expect(mockFileModel.updateGlobalFile).not.toHaveBeenCalled();
      expect(mockFileModel.create).toHaveBeenCalledWith(
        expect.objectContaining({
          fileHash: 'existing-hash',
          url: 'new/path.txt',
        }),
        false,
        recordTx,
      );
    });
  });

  describe('isContentStored', () => {
    const isStored = () => service.isContentStored('hash', 'skills/source_files/');

    it('needs the global file under the prefix and its object in place', async () => {
      const url = 'skills/source_files/zip/a.md';
      const getFileMetadata = vi.mocked(service['impl'].getFileMetadata);
      mockFileModel.checkHash = vi.fn();
      getFileMetadata.mockResolvedValue({ contentLength: 1, contentType: 'text/markdown' });

      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url });
      await expect(isStored()).resolves.toBe(true);

      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'files/a.md' });
      await expect(isStored()).resolves.toBe(false);

      mockFileModel.checkHash.mockResolvedValue({ isExist: false });
      await expect(isStored()).resolves.toBe(false);

      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url });
      getFileMetadata.mockRejectedValue(new Error('NoSuchKey'));
      await expect(isStored()).resolves.toBe(false);
    });
  });

  describe('createGlobalFile', () => {
    beforeEach(() => {
      mockFileModel.checkHash = vi.fn();
      mockFileModel.createGlobalFile = vi.fn();
    });

    it('should create global file with metadata when hash does not exist', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: false });
      mockFileModel.createGlobalFile.mockResolvedValue([{ hashId: 'test-hash' }]);

      const result = await service.createGlobalFile({
        fileHash: 'test-hash',
        fileType: 'text/markdown',
        metadata: {
          dirname: 'skills/source_files/abc123',
          filename: 'README.md',
          path: 'skills/source_files/abc123/README.md',
        },
        size: 1024,
        url: 'skills/source_files/abc123/README.md',
      });

      expect(result).toEqual({ fileHash: 'test-hash' });
      expect(mockFileModel.createGlobalFile).toHaveBeenCalledWith({
        creator: mockUserId,
        fileType: 'text/markdown',
        hashId: 'test-hash',
        metadata: {
          dirname: 'skills/source_files/abc123',
          filename: 'README.md',
          path: 'skills/source_files/abc123/README.md',
        },
        size: 1024,
        url: 'skills/source_files/abc123/README.md',
      });
    });

    it('should not create global file when hash already exists with same url', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'some/path.txt' });

      const result = await service.createGlobalFile({
        fileHash: 'existing-hash',
        fileType: 'text/plain',
        size: 100,
        url: 'some/path.txt',
      });

      expect(result).toEqual({ fileHash: 'existing-hash' });
      expect(mockFileModel.createGlobalFile).not.toHaveBeenCalled();
      expect(mockFileModel.updateGlobalFile).not.toHaveBeenCalled();
    });

    it('should update url when hash exists but url changed', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: true, url: 'old/path.txt' });

      const result = await service.createGlobalFile({
        fileHash: 'existing-hash',
        fileType: 'text/plain',
        metadata: { dirname: 'new', filename: 'path.txt', path: 'new/path.txt' },
        size: 100,
        url: 'new/path.txt',
      });

      expect(result).toEqual({ fileHash: 'existing-hash' });
      expect(mockFileModel.createGlobalFile).not.toHaveBeenCalled();
      expect(mockFileModel.updateGlobalFile).toHaveBeenCalledWith('existing-hash', {
        metadata: { dirname: 'new', filename: 'path.txt', path: 'new/path.txt' },
        url: 'new/path.txt',
      });
    });

    it('should work without metadata', async () => {
      mockFileModel.checkHash.mockResolvedValue({ isExist: false });
      mockFileModel.createGlobalFile.mockResolvedValue([{ hashId: 'test-hash' }]);

      await service.createGlobalFile({
        fileHash: 'test-hash',
        fileType: 'text/plain',
        size: 100,
        url: 'some/path.txt',
      });

      expect(mockFileModel.createGlobalFile).toHaveBeenCalledWith({
        creator: mockUserId,
        fileType: 'text/plain',
        hashId: 'test-hash',
        metadata: undefined,
        size: 100,
        url: 'some/path.txt',
      });
    });
  });
});
