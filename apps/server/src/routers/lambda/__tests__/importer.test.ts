import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ImportResultData } from '@/types/importer';

import { importerRouter, MAX_IMPORT_FILE_BYTES, MAX_IMPORT_TABLE_ROWS } from '../importer';

const mockGetFileContent = vi.fn();
const mockGetFileMetadata = vi.fn();
const mockDeleteFile = vi.fn();
const mockImportData = vi.fn();
const mockImportPgData = vi.fn();
const mockAssertActive = vi.fn();
const mockReleaseBestEffort = vi.fn();

vi.mock('@/database/repositories/dataImporter', () => ({
  DataImporterRepos: vi.fn().mockImplementation(function () {
    return {
      importData: mockImportData,
      importPgData: mockImportPgData,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFileContent: mockGetFileContent,
      getFileMetadata: mockGetFileMetadata,
      deleteFile: mockDeleteFile,
    };
  }),
}));

vi.mock('@/server/services/fileUpload', () => ({
  FileUploadService: vi.fn().mockImplementation(function () {
    return {
      assertActive: mockAssertActive,
      releaseBestEffort: mockReleaseBestEffort,
    };
  }),
}));

describe('importerRouter', () => {
  const mockFileContent = JSON.stringify({
    version: 1,
    messages: [],
  });

  const mockPgData = {
    data: {},
    mode: 'pglite' as const,
    schemaHash: 'hash',
  };

  const mockImportResult: ImportResultData = {
    success: true,
    results: { messages: { added: 1, errors: 0, skips: 0 } },
  };

  const mockImportErrorResult: ImportResultData = {
    success: false,
    error: {
      message: 'Import failed',
      details: 'Error details',
    },
    results: {},
  };

  beforeEach(() => {
    mockAssertActive.mockResolvedValue({ id: 'upload-1', status: 'active' });
    mockGetFileContent.mockResolvedValue(mockFileContent);
    mockGetFileMetadata.mockResolvedValue({ contentLength: mockFileContent.length });
    mockImportData.mockResolvedValue(mockImportResult);
    mockImportPgData.mockResolvedValue(mockImportResult);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const ctx = {
    userId: 'user-1',
    serverDB: {} as any,
  };

  describe('importByFile', () => {
    it('should successfully import file data', async () => {
      const caller = importerRouter.createCaller(ctx);

      const result = await caller.importByFile({ pathname: 'test.json' });

      expect(result).toEqual(mockImportResult);
      expect(mockGetFileContent).toHaveBeenCalledWith('test.json', undefined, {
        maxBytes: MAX_IMPORT_FILE_BYTES,
        op: 'importer.importByFile',
      });
      expect(mockImportData).toHaveBeenCalledWith(JSON.parse(mockFileContent));
      expect(mockReleaseBestEffort).toHaveBeenCalledWith('test.json');
      expect(mockDeleteFile).not.toHaveBeenCalled();
    });

    it('refuses a pathname without an upload session of the caller', async () => {
      mockAssertActive.mockRejectedValue(
        new TRPCError({ code: 'CONFLICT', message: 'Upload session is not active' }),
      );
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'files/other.json' })).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      expect(mockGetFileMetadata).not.toHaveBeenCalled();
      expect(mockGetFileContent).not.toHaveBeenCalled();
      expect(mockDeleteFile).not.toHaveBeenCalled();
      expect(mockImportData).not.toHaveBeenCalled();
    });

    it('should handle PG data import', async () => {
      mockGetFileContent.mockResolvedValue(JSON.stringify(mockPgData));

      const caller = importerRouter.createCaller(ctx);

      const result = await caller.importByFile({ pathname: 'test.json' });

      expect(result).toEqual(mockImportResult);
      expect(mockImportPgData).toHaveBeenCalledWith(mockPgData);
    });

    it('should throw error when file read fails', async () => {
      mockGetFileContent.mockRejectedValue(new Error('File read error'));

      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toThrow(TRPCError);
    });

    it('should throw error for invalid JSON', async () => {
      mockGetFileContent.mockResolvedValue('invalid json');

      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toThrow(TRPCError);
    });

    it('rejects a file over the size limit without reading it', async () => {
      mockGetFileMetadata.mockResolvedValue({ contentLength: MAX_IMPORT_FILE_BYTES + 1 });
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
      });
      expect(mockGetFileContent).not.toHaveBeenCalled();
      expect(mockReleaseBestEffort).toHaveBeenCalledWith('test.json');
    });

    it('rejects a file whose metadata cannot be read', async () => {
      mockGetFileMetadata.mockRejectedValue(new Error('NotFound'));
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      });
      expect(mockGetFileContent).not.toHaveBeenCalled();
    });

    it('rejects a PG backup with a table over the row limit', async () => {
      mockGetFileContent.mockResolvedValue(
        JSON.stringify({
          ...mockPgData,
          data: { messages: Array.from({ length: MAX_IMPORT_TABLE_ROWS + 1 }, () => ({})) },
        }),
      );
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
      });
      expect(mockImportPgData).not.toHaveBeenCalled();
      expect(mockReleaseBestEffort).toHaveBeenCalledWith('test.json');
    });

    it('rejects a legacy backup with a table over the row limit', async () => {
      mockGetFileContent.mockResolvedValue(
        JSON.stringify({
          version: 1,
          messages: Array.from({ length: MAX_IMPORT_TABLE_ROWS + 1 }, () => ({})),
        }),
      );
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).rejects.toMatchObject({
        code: 'PAYLOAD_TOO_LARGE',
      });
      expect(mockImportData).not.toHaveBeenCalled();
    });

    it('imports a table exactly at the row limit', async () => {
      const data = {
        ...mockPgData,
        data: { messages: Array.from({ length: MAX_IMPORT_TABLE_ROWS }, () => ({})) },
      };
      mockGetFileContent.mockResolvedValue(JSON.stringify(data));
      const caller = importerRouter.createCaller(ctx);

      await expect(caller.importByFile({ pathname: 'test.json' })).resolves.toEqual(
        mockImportResult,
      );
    });
  });

  describe('importByPost', () => {
    it('should successfully import posted data', async () => {
      const caller = importerRouter.createCaller(ctx);

      const postData = {
        data: {
          version: 1,
          messages: [],
        },
      };

      const result = await caller.importByPost(postData);

      expect(result).toEqual(mockImportResult);
      expect(mockImportData).toHaveBeenCalledWith(postData.data);
    });

    it('should handle import failure', async () => {
      mockImportData.mockResolvedValue(mockImportErrorResult);

      const caller = importerRouter.createCaller(ctx);

      const result = await caller.importByPost({
        data: {
          version: 1,
          messages: [],
        },
      });

      expect(result).toEqual(mockImportErrorResult);
    });
  });

  describe('importPgByPost', () => {
    it('should successfully import PG data', async () => {
      const caller = importerRouter.createCaller(ctx);

      const result = await caller.importPgByPost(mockPgData);

      expect(result).toEqual(mockImportResult);
      expect(mockImportPgData).toHaveBeenCalledWith(mockPgData);
    });

    it('should handle import failure', async () => {
      mockImportPgData.mockResolvedValue(mockImportErrorResult);

      const caller = importerRouter.createCaller(ctx);

      const result = await caller.importPgByPost(mockPgData);

      expect(result).toEqual(mockImportErrorResult);
    });

    it('rejects a table over the row limit', async () => {
      const caller = importerRouter.createCaller(ctx);

      await expect(
        caller.importPgByPost({
          ...mockPgData,
          data: { messages: Array.from({ length: MAX_IMPORT_TABLE_ROWS + 1 }, () => ({})) },
        }),
      ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
      expect(mockImportPgData).not.toHaveBeenCalled();
    });
  });
});
