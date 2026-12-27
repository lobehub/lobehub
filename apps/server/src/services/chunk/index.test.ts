// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AsyncTaskError,
  AsyncTaskErrorType,
  AsyncTaskStatus,
  AsyncTaskType,
} from '@/types/asyncTask';

import { ChunkService } from './index';

const {
  mockAsyncTaskModelCreate,
  mockAsyncTaskModelFindById,
  mockAsyncTaskModelUpdate,
  mockChunkContent,
  mockCreateAsyncCaller,
  mockEmbeddingChunks,
  mockFileModelFindById,
  mockFileModelUpdate,
  mockParseFileToChunks,
} = vi.hoisted(() => ({
  mockAsyncTaskModelCreate: vi.fn(),
  mockAsyncTaskModelFindById: vi.fn(),
  mockAsyncTaskModelUpdate: vi.fn(),
  mockChunkContent: vi.fn(),
  mockCreateAsyncCaller: vi.fn(),
  mockEmbeddingChunks: vi.fn(),
  mockFileModelFindById: vi.fn(),
  mockFileModelUpdate: vi.fn(),
  mockParseFileToChunks: vi.fn(),
}));

vi.mock('@/database/models/asyncTask', () => ({
  AsyncTaskModel: vi.fn(function () {
    return {
      create: mockAsyncTaskModelCreate,
      findById: mockAsyncTaskModelFindById,
      update: mockAsyncTaskModelUpdate,
    };
  }),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return {
      findById: mockFileModelFindById,
      update: mockFileModelUpdate,
    };
  }),
}));

vi.mock('@/server/modules/ContentChunk', () => ({
  ContentChunk: vi.fn(function () {
    return {
      chunkContent: mockChunkContent,
    };
  }),
}));

vi.mock('@/server/routers/async', () => ({
  createAsyncCaller: mockCreateAsyncCaller,
}));

describe('ChunkService', () => {
  const userId = 'test-user-id';
  const mockDb = {} as any;
  let service: ChunkService;
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();

    mockAsyncTaskModelCreate.mockResolvedValue('task-1');
    mockAsyncTaskModelUpdate.mockResolvedValue(undefined);
    mockChunkContent.mockResolvedValue({ chunks: [{ id: 'chunk-1', index: 0, text: 'chunk' }] });
    mockCreateAsyncCaller.mockResolvedValue({
      file: {
        embeddingChunks: mockEmbeddingChunks,
        parseFileToChunks: mockParseFileToChunks,
      },
    });
    mockEmbeddingChunks.mockResolvedValue(undefined);
    mockFileModelFindById.mockResolvedValue({ id: 'file-1', name: 'file-1.pdf' });
    mockFileModelUpdate.mockResolvedValue(undefined);
    mockParseFileToChunks.mockResolvedValue(undefined);

    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(function () {});
    service = new ChunkService(mockDb, userId);
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  describe('chunkContent', () => {
    it('should delegate chunking to ContentChunk', async () => {
      const params = {
        content: new Uint8Array([1, 2, 3]),
        filename: 'test.md',
        fileType: 'text/markdown',
      };

      const result = await service.chunkContent(params);

      expect(mockChunkContent).toHaveBeenCalledWith(params);
      expect(result).toEqual({ chunks: [{ id: 'chunk-1', index: 0, text: 'chunk' }] });
    });
  });

  describe('asyncEmbeddingFileChunks', () => {
    it('should return undefined when file is not found', async () => {
      mockFileModelFindById.mockResolvedValue(undefined);

      await expect(service.asyncEmbeddingFileChunks('missing-file')).resolves.toBeUndefined();

      expect(mockAsyncTaskModelCreate).not.toHaveBeenCalled();
      expect(mockFileModelUpdate).not.toHaveBeenCalled();
      expect(mockCreateAsyncCaller).not.toHaveBeenCalled();
    });

    it('should create task, update file, and trigger embedding successfully', async () => {
      const taskId = await service.asyncEmbeddingFileChunks('file-1');

      expect(taskId).toBe('task-1');
      expect(mockAsyncTaskModelCreate).toHaveBeenCalledWith({
        status: AsyncTaskStatus.Pending,
        type: AsyncTaskType.Embedding,
      });
      expect(mockFileModelUpdate).toHaveBeenCalledWith('file-1', { embeddingTaskId: 'task-1' });
      expect(mockCreateAsyncCaller).toHaveBeenCalledWith({ userId });
      expect(mockEmbeddingChunks).toHaveBeenCalledWith({ fileId: 'file-1', taskId: 'task-1' });
      expect(mockAsyncTaskModelUpdate).not.toHaveBeenCalled();
    });

    it('should mark task as error when embedding trigger fails', async () => {
      const triggerError = new Error('embedding trigger failed');
      mockEmbeddingChunks.mockRejectedValue(triggerError);

      const taskId = await service.asyncEmbeddingFileChunks('file-1');

      expect(taskId).toBe('task-1');
      expect(consoleErrorSpy).toHaveBeenCalledWith('[embeddingFileChunks] error:', triggerError);
      expect(mockAsyncTaskModelUpdate).toHaveBeenCalledTimes(1);
      expect(mockAsyncTaskModelUpdate).toHaveBeenCalledWith('task-1', {
        error: new AsyncTaskError(
          AsyncTaskErrorType.TaskTriggerError,
          'trigger chunk embedding async task error. Please make sure the APP_URL is available from your server. You can check the proxy config or WAF blocking',
        ),
        status: AsyncTaskStatus.Error,
      });
    });

    it('should keep the error the async procedure recorded instead of the APP_URL hint', async () => {
      mockEmbeddingChunks.mockRejectedValue(
        new Error('embedding storage is beyond the plan limit'),
      );
      mockAsyncTaskModelFindById.mockResolvedValue({
        error: new AsyncTaskError(AsyncTaskErrorType.EmbeddingQuotaExceeded, 'quota is full'),
        id: 'task-1',
        status: AsyncTaskStatus.Error,
      });

      await expect(service.asyncEmbeddingFileChunks('file-1')).resolves.toBe('task-1');

      expect(mockAsyncTaskModelUpdate).not.toHaveBeenCalled();
    });
  });

  describe('asyncParseFileToChunks', () => {
    it('should return undefined when file is not found', async () => {
      mockFileModelFindById.mockResolvedValue(undefined);

      await expect(service.asyncParseFileToChunks('missing-file')).resolves.toBeUndefined();

      expect(mockAsyncTaskModelCreate).not.toHaveBeenCalled();
      expect(mockFileModelUpdate).not.toHaveBeenCalled();
      expect(mockCreateAsyncCaller).not.toHaveBeenCalled();
    });

    it('does not submit a video through a document-only entry point', async () => {
      mockFileModelFindById.mockResolvedValue({
        fileType: 'video/mp4',
        name: 'misnamed.txt',
        size: 4096,
      });
      await service.asyncParseFileToChunks('video');
      expect(mockAsyncTaskModelCreate).not.toHaveBeenCalled();
    });

    it.each(['mp4', 'webm'])(
      'schedules %s for transcription without a text loader',
      async (type) => {
        await service.enqueueFileParse(
          {
            id: 'video',
            chunkTaskId: null,
            fileType: 'video/' + type,
            name: 'clip.' + type,
            size: 4096,
          },
          { transcribeVideo: true },
        );
        expect(mockParseFileToChunks).toHaveBeenCalledWith({ fileId: 'video', taskId: 'task-1' });
      },
    );

    it('applies the parse size limit to videos before starting transcription', async () => {
      await service.enqueueFileParse(
        {
          id: 'video',
          chunkTaskId: null,
          fileType: 'video/mp4',
          name: 'clip.mp4',
          size: 126_693_952,
        },
        { transcribeVideo: true },
      );
      expect(mockAsyncTaskModelUpdate).toHaveBeenCalledWith(
        'task-1',
        expect.objectContaining({ status: AsyncTaskStatus.Error }),
      );
      expect(mockParseFileToChunks).not.toHaveBeenCalled();
    });

    it('should create an error task for files larger than the in-memory parser limit', async () => {
      mockFileModelFindById.mockResolvedValue({
        id: 'large-file',
        name: 'large-file.pdf',
        size: 64 * 1024 * 1024 + 1,
      });

      await expect(service.asyncParseFileToChunks('large-file')).resolves.toBe('task-1');

      expect(mockAsyncTaskModelCreate).toHaveBeenCalledWith({
        status: AsyncTaskStatus.Error,
        type: AsyncTaskType.Chunking,
      });
      expect(mockFileModelUpdate).toHaveBeenCalledWith('large-file', { chunkTaskId: 'task-1' });
      expect(mockAsyncTaskModelUpdate).toHaveBeenCalledWith('task-1', {
        error: new AsyncTaskError(
          AsyncTaskErrorType.FileTooLargeToParse,
          'Files larger than 67108864 bytes cannot be parsed in memory',
        ),
        status: AsyncTaskStatus.Error,
      });
      expect(mockCreateAsyncCaller).not.toHaveBeenCalled();
    });

    // https://github.com/lobehub/lobehub/issues/19620
    it('should not create a chunking task for a format no chunking loader can parse', async () => {
      mockFileModelFindById.mockResolvedValue({
        id: 'dwg-file',
        name: 'floor-plan.dwg',
        size: 1024,
      });

      await expect(service.asyncParseFileToChunks('dwg-file')).resolves.toBeUndefined();

      expect(mockAsyncTaskModelCreate).not.toHaveBeenCalled();
      expect(mockFileModelUpdate).not.toHaveBeenCalled();
      expect(mockCreateAsyncCaller).not.toHaveBeenCalled();
    });

    it('should skip creating a new task when skipExist is true and task already exists', async () => {
      mockFileModelFindById.mockResolvedValue({ chunkTaskId: 'existing-task', id: 'file-1' });

      await expect(service.asyncParseFileToChunks('file-1', true)).resolves.toBeUndefined();

      expect(mockAsyncTaskModelCreate).not.toHaveBeenCalled();
      expect(mockFileModelUpdate).not.toHaveBeenCalled();
      expect(mockCreateAsyncCaller).not.toHaveBeenCalled();
    });

    it('should create task, update file, and trigger chunk parsing successfully', async () => {
      const taskId = await service.asyncParseFileToChunks('file-1');

      expect(taskId).toBe('task-1');
      expect(mockAsyncTaskModelCreate).toHaveBeenCalledWith({
        status: AsyncTaskStatus.Processing,
        type: AsyncTaskType.Chunking,
      });
      expect(mockFileModelUpdate).toHaveBeenCalledWith('file-1', { chunkTaskId: 'task-1' });
      expect(mockCreateAsyncCaller).toHaveBeenCalledWith({ userId });
      expect(mockParseFileToChunks).toHaveBeenCalledWith({ fileId: 'file-1', taskId: 'task-1' });
      expect(mockAsyncTaskModelUpdate).not.toHaveBeenCalled();
    });

    it('should mark task as error when parse trigger fails asynchronously', async () => {
      const triggerError = new Error('parse trigger failed');
      mockParseFileToChunks.mockRejectedValue(triggerError);

      const taskId = await service.asyncParseFileToChunks('file-1');

      expect(taskId).toBe('task-1');

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });

      expect(consoleErrorSpy).toHaveBeenCalledWith('[ParseFileToChunks] error:', triggerError);
      expect(mockAsyncTaskModelUpdate).toHaveBeenCalledWith('task-1', {
        error: new AsyncTaskError(
          AsyncTaskErrorType.TaskTriggerError,
          'trigger chunk embedding async task error. Please make sure the APP_URL is available from your server. You can check the proxy config or WAF blocking',
        ),
        status: AsyncTaskStatus.Error,
      });
    });
  });
});
