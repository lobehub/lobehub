import { trace } from '@lobechat/observability-otel/api';
import { TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

import { AsyncTaskModel } from '@/database/models/asyncTask';
import { GenerationModel } from '@/database/models/generation';
import { FileService } from '@/server/services/file';
import { AsyncTaskStatus, AsyncTaskType } from '@/types/asyncTask';

import { generationRouter } from '../generation';

vi.mock('@/database/models/asyncTask');
vi.mock('@/database/models/generation');
vi.mock('@/server/services/file');

describe('generationRouter', () => {
  const mockCtx = {
    userId: 'test-user',
  };

  describe('getGenerationStatus', () => {
    it('binds a visitor result to the exact conversation, kind, share and generation before signing URLs', async () => {
      const callerScope = { userId: 'test-user', workspaceId: null };
      const visitorShare = {
        agentId: 'agent',
        shareId: 'share',
        visitorUserId: 'test-user',
        workspaceId: null,
      };
      const spendOrigin = { visitorShare };
      const checkTimeoutTasks = vi.fn();
      const findByIdAndTransform = vi.fn().mockResolvedValue({ id: 'gen-1' });
      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks,
          findById: vi.fn().mockResolvedValue({
            ...callerScope,
            metadata: { shareTopicId: 'conversation', spendOrigin },
            status: AsyncTaskStatus.Success,
            type: AsyncTaskType.ImageGeneration,
          }),
        } as unknown as AsyncTaskModel;
      });
      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          findByAsyncTaskId: vi.fn().mockResolvedValue({ ...callerScope, id: 'gen-1' }),
          findByIdAndTransform,
        } as unknown as GenerationModel;
      });
      const ctx = {
        ...callerScope,
        generationShareScope: { topicId: 'conversation', type: 'image' as const },
        spendOrigin,
      };
      const input = { asyncTaskId: 'task-1', generationId: 'gen-1' };
      for (const scope of [
        { topicId: 'other', type: 'image' as const },
        { topicId: 'conversation', type: 'video' as const },
      ]) {
        await expect(
          generationRouter
            .createCaller({ ...ctx, generationShareScope: scope })
            .getGenerationStatus(input),
        ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      await expect(
        generationRouter
          .createCaller({
            ...ctx,
            spendOrigin: { visitorShare: { ...visitorShare, shareId: 'other' } },
          })
          .getGenerationStatus(input),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const caller = generationRouter.createCaller(ctx);
      await expect(
        caller.getGenerationStatus({ ...input, generationId: 'other' }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(findByIdAndTransform).not.toHaveBeenCalled();
      expect(checkTimeoutTasks).not.toHaveBeenCalled();
      await expect(caller.getGenerationStatus(input)).resolves.toMatchObject({
        generation: { id: 'gen-1' },
      });
    });

    it('should tag the request span with the polled task type', async () => {
      const activeSpan = { setAttributes: vi.fn() };
      const getActiveSpan = vi.spyOn(trace, 'getActiveSpan').mockReturnValue(activeSpan as any);
      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: vi.fn().mockResolvedValue(undefined),
          findById: vi.fn().mockResolvedValue({
            error: null,
            id: 'task-1',
            status: AsyncTaskStatus.Processing,
            type: 'video_generation',
          }),
        } as any;
      });
      vi.mocked(GenerationModel).mockImplementation(function () {
        return {} as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });

      const caller = generationRouter.createCaller(mockCtx);
      await caller.getGenerationStatus({ asyncTaskId: 'task-1', generationId: 'gen-1' });

      expect(activeSpan.setAttributes).toHaveBeenCalledWith({
        'generation.task.status': AsyncTaskStatus.Processing,
        'generation.task.type': 'video_generation',
      });
      getActiveSpan.mockRestore();
    });

    it('should return generation status when task is successful', async () => {
      const mockGeneration = {
        id: 'gen-1',
        asset: { url: 'https://example.com/image.jpg' },
      };
      const mockAsyncTask = {
        id: 'task-1',
        status: AsyncTaskStatus.Success,
        error: null,
      };
      const mockCheckTimeoutTasks = vi.fn().mockResolvedValue(undefined);
      const mockFindById = vi.fn().mockResolvedValue(mockAsyncTask);
      const mockFindByIdAndTransform = vi.fn().mockResolvedValue(mockGeneration);

      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: mockCheckTimeoutTasks,
          findById: mockFindById,
        } as any;
      });
      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          findByIdAndTransform: mockFindByIdAndTransform,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.getGenerationStatus({
        generationId: 'gen-1',
        asyncTaskId: 'task-1',
      });

      expect(result.status).toBe(AsyncTaskStatus.Success);
      expect(result.generation).toEqual(mockGeneration);
      expect(result.error).toBeNull();
      expect(mockCheckTimeoutTasks).toHaveBeenCalledWith(['task-1']);
      expect(mockFindById).toHaveBeenCalledWith('task-1');
      expect(mockFindByIdAndTransform).toHaveBeenCalledWith('gen-1');
    });

    it('should return error when task failed', async () => {
      const mockError = { code: 'GENERATION_ERROR', message: 'Generation failed' };
      const mockAsyncTask = {
        id: 'task-1',
        status: AsyncTaskStatus.Error,
        error: mockError,
      };
      const mockCheckTimeoutTasks = vi.fn().mockResolvedValue(undefined);
      const mockFindById = vi.fn().mockResolvedValue(mockAsyncTask);

      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: mockCheckTimeoutTasks,
          findById: mockFindById,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.getGenerationStatus({
        generationId: 'gen-1',
        asyncTaskId: 'task-1',
      });

      expect(result.status).toBe(AsyncTaskStatus.Error);
      expect(result.generation).toBeNull();
      expect(result.error).toEqual(mockError);
      expect(result.requestedModelId).toBeUndefined();
    });

    it('should surface persisted requestedModelId from async task metadata', async () => {
      const mockError = { body: { detail: 'Insufficient budget' }, name: 'FreePlanLimit' };
      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: vi.fn().mockResolvedValue(undefined),
          findById: vi.fn().mockResolvedValue({
            error: mockError,
            id: 'task-1',
            metadata: { requestedModelId: 'routed-model' },
            status: AsyncTaskStatus.Error,
          }),
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);
      const result = await caller.getGenerationStatus({
        asyncTaskId: 'task-1',
        generationId: 'gen-1',
      });

      expect(result.status).toBe(AsyncTaskStatus.Error);
      expect(result.error).toEqual(mockError);
      expect(result.requestedModelId).toBe('routed-model');
    });

    it('should return pending status when task is running', async () => {
      const mockAsyncTask = {
        id: 'task-1',
        status: AsyncTaskStatus.Pending,
        error: null,
      };
      const mockCheckTimeoutTasks = vi.fn().mockResolvedValue(undefined);
      const mockFindById = vi.fn().mockResolvedValue(mockAsyncTask);

      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: mockCheckTimeoutTasks,
          findById: mockFindById,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.getGenerationStatus({
        generationId: 'gen-1',
        asyncTaskId: 'task-1',
      });

      expect(result.status).toBe(AsyncTaskStatus.Pending);
      expect(result.generation).toBeNull();
      expect(result.error).toBeNull();
    });

    it('should throw error when async task not found', async () => {
      const mockCheckTimeoutTasks = vi.fn().mockResolvedValue(undefined);
      const mockFindById = vi.fn().mockResolvedValue(null);

      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: mockCheckTimeoutTasks,
          findById: mockFindById,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      await expect(
        caller.getGenerationStatus({
          generationId: 'gen-1',
          asyncTaskId: 'task-1',
        }),
      ).rejects.toThrow(TRPCError);
    });

    it('should throw error when generation not found for successful task', async () => {
      const mockAsyncTask = {
        id: 'task-1',
        status: AsyncTaskStatus.Success,
        error: null,
      };
      const mockCheckTimeoutTasks = vi.fn().mockResolvedValue(undefined);
      const mockFindById = vi.fn().mockResolvedValue(mockAsyncTask);
      const mockFindByIdAndTransform = vi.fn().mockResolvedValue(null);

      vi.mocked(AsyncTaskModel).mockImplementation(function () {
        return {
          checkTimeoutTasks: mockCheckTimeoutTasks,
          findById: mockFindById,
        } as any;
      });
      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          findByIdAndTransform: mockFindByIdAndTransform,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      await expect(
        caller.getGenerationStatus({
          generationId: 'gen-1',
          asyncTaskId: 'task-1',
        }),
      ).rejects.toThrow(TRPCError);
    });
  });

  describe('deleteGeneration', () => {
    it('should delete generation with thumbnail', async () => {
      const mockDeletedGeneration = {
        id: 'gen-1',
        asset: { thumbnailUrl: 'thumb-key' },
      };
      const mockDelete = vi.fn().mockResolvedValue(mockDeletedGeneration);
      const mockDeleteFile = vi.fn().mockResolvedValue(true);
      const mockGenerationFindById = vi
        .fn()
        .mockResolvedValue({ ...mockDeletedGeneration, userId: 'test-user' });

      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          delete: mockDelete,
          findById: mockGenerationFindById,
        } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {
          deleteFile: mockDeleteFile,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.deleteGeneration({ generationId: 'gen-1' });

      expect(result).toEqual(mockDeletedGeneration);
      expect(mockDelete).toHaveBeenCalledWith('gen-1');
      expect(mockDeleteFile).toHaveBeenCalledWith('thumb-key');
    });

    it('should delete generation without thumbnail', async () => {
      const mockDeletedGeneration = {
        id: 'gen-1',
        asset: { url: 'main-url' },
      };
      const mockDelete = vi.fn().mockResolvedValue(mockDeletedGeneration);
      const mockDeleteFile = vi.fn().mockResolvedValue(true);
      const mockGenerationFindById = vi
        .fn()
        .mockResolvedValue({ ...mockDeletedGeneration, userId: 'test-user' });

      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          delete: mockDelete,
          findById: mockGenerationFindById,
        } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {
          deleteFile: mockDeleteFile,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.deleteGeneration({ generationId: 'gen-1' });

      expect(result).toEqual(mockDeletedGeneration);
      expect(mockDelete).toHaveBeenCalledWith('gen-1');
      expect(mockDeleteFile).not.toHaveBeenCalled();
    });

    it('should keep the layer files but delete their thumbnails with the generation', async () => {
      const mockDeletedGeneration = {
        asset: {
          layers: [
            { fileId: 'file-layer-0', thumbnailUrl: 'layer-0_thumb.webp', url: 'layer-0.jpg' },
            { fileId: 'file-layer-1', thumbnailUrl: 'layer-1_thumb.webp', url: 'layer-1.png' },
          ],
          thumbnailUrl: 'thumb-key',
          url: 'composite.png',
        },
        id: 'gen-1',
      };
      const mockDeleteFile = vi.fn().mockResolvedValue(true);
      const mockDeleteFiles = vi.fn().mockResolvedValue(true);

      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          delete: vi.fn().mockResolvedValue(mockDeletedGeneration),
          findById: vi.fn().mockResolvedValue({ ...mockDeletedGeneration, userId: 'test-user' }),
        } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return { deleteFile: mockDeleteFile, deleteFiles: mockDeleteFiles } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);
      await caller.deleteGeneration({ generationId: 'gen-1' });

      expect(mockDeleteFile).toHaveBeenCalledWith('thumb-key');
      // Like the main file, each layer image stays in the file library
      expect(mockDeleteFiles).toHaveBeenCalledWith(['layer-0_thumb.webp', 'layer-1_thumb.webp']);
    });

    it('should handle when generation not found', async () => {
      const mockDelete = vi.fn().mockResolvedValue(null);
      const mockDeleteFile = vi.fn().mockResolvedValue(true);
      const mockGenerationFindById = vi.fn().mockResolvedValue(undefined);

      vi.mocked(GenerationModel).mockImplementation(function () {
        return {
          delete: mockDelete,
          findById: mockGenerationFindById,
        } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {
          deleteFile: mockDeleteFile,
        } as any;
      });

      const caller = generationRouter.createCaller(mockCtx);

      const result = await caller.deleteGeneration({ generationId: 'gen-1' });

      expect(result).toBeUndefined();
      expect(mockDelete).not.toHaveBeenCalled();
      expect(mockDeleteFile).not.toHaveBeenCalled();
    });
  });
});
