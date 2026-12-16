import type { Mock } from 'vitest';
import { describe, expect, it, vi } from 'vitest';

import { serverDBEnv } from '@/config/db';
import { GenerationBatchModel } from '@/database/models/generationBatch';
import { GenerationDeletionRepo } from '@/database/repositories/generationDeletion';
import { type GenerationBatchItem } from '@/database/schemas/generation';
import { FileService } from '@/server/services/file';
import { getVideoAvgLatencies } from '@/server/services/generation/latency';

import { generationBatchRouter } from '../generationBatch';

vi.mock('@/database/models/generationBatch');
vi.mock('@/database/repositories/generationDeletion');
vi.mock('@/server/services/file');
vi.mock('@/server/services/generation/latency', () => ({
  getVideoAvgLatencies: vi.fn(),
  getVideoLatencyKey: ({ model, provider }: { model: string; provider: string }) =>
    `${provider}\0${model}`,
}));

/** The delete runs through the repository; `findById` stays on the model. */
const mockDeleteBatch = (deleteBatch: Mock) =>
  vi.mocked(GenerationDeletionRepo).mockImplementation(function () {
    // Partial mock: the router only calls `deleteBatch`.
    return { deleteBatch } as unknown as GenerationDeletionRepo;
  });

const createDeletedBatch = (id: string, prompt = 'Test prompt'): GenerationBatchItem => ({
  id,
  userId: 'test-user',
  workspaceId: null,
  generationTopicId: 'topic-1',
  provider: 'test-provider',
  model: 'test-model',
  prompt,
  width: 1024,
  height: 1024,
  ratio: null,
  config: null,
  accessedAt: new Date(),
  deletedAt: null,
  isDeleted: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe('generationBatchRouter', () => {
  const mockCtx = {
    userId: 'test-user',
    serverDB: {} as any,
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ['member', 'test-user', true],
    ['member', 'another-member', false],
    ['admin', 'another-member', false],
    ['owner', 'another-member', true],
  ] as const)(
    'workspace %s deleting batch created by %s (allowed=%s)',
    async (role, creator, allowed) => {
      const batch = {
        ...createDeletedBatch('workspace-batch'),
        userId: creator,
        workspaceId: 'workspace-1',
      };
      const remove = vi
        .fn()
        .mockResolvedValue({ deletedBatch: batch, filesToDelete: ['generated.png'] });
      const deleteFiles = vi.fn().mockResolvedValue(undefined);
      mockDeleteBatch(remove);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { findById: vi.fn().mockResolvedValue(batch) } as unknown as GenerationBatchModel;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return { deleteFiles } as unknown as FileService;
      });
      const ctx = { ...mockCtx, workspaceId: 'workspace-1', workspaceRole: role };
      const operation = generationBatchRouter
        .createCaller(ctx)
        .deleteGenerationBatch({ batchId: batch.id });

      if (allowed) {
        await expect(operation).resolves.toEqual(batch);
        expect(deleteFiles).toHaveBeenCalledWith(['generated.png']);
      } else {
        await expect(operation).rejects.toMatchObject({ code: 'FORBIDDEN' });
        expect(remove).not.toHaveBeenCalled();
        expect(deleteFiles).not.toHaveBeenCalled();
      }
    },
  );

  it('should get generation batches by topic id', async () => {
    const mockBatches = [
      {
        id: 'batch-1',
        topicId: 'topic-1',
        prompt: 'Test prompt',
        generations: [
          { id: 'gen-1', batchId: 'batch-1' },
          { id: 'gen-2', batchId: 'batch-1' },
        ],
      },
      {
        id: 'batch-2',
        topicId: 'topic-1',
        prompt: 'Another prompt',
        generations: [{ id: 'gen-3', batchId: 'batch-2' }],
      },
    ];

    const mockQuery = vi.fn().mockResolvedValue(mockBatches);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        queryGenerationBatchesByTopicIdWithGenerations: mockQuery,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);

    const result = await caller.getGenerationBatches({ topicId: 'topic-1' });

    expect(result).toEqual(mockBatches);
    expect(mockQuery).toHaveBeenCalledWith('topic-1');
  });

  it('should delete generation batch without thumbnails', async () => {
    const mockBatchId = 'batch-123';
    const mockDeletedBatch: GenerationBatchItem = createDeletedBatch(mockBatchId);

    const mockDelete = vi.fn().mockResolvedValue({
      deletedBatch: mockDeletedBatch,
      filesToDelete: [], // no thumbnails
    });
    const mockDeleteFiles = vi.fn();

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(mockDeletedBatch),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    expect(result).toEqual(mockDeletedBatch);
    expect(mockDelete).toHaveBeenCalledWith(mockBatchId, serverDBEnv.REMOVE_GLOBAL_FILE);
    expect(mockDeleteFiles).not.toHaveBeenCalled(); // no files to delete
  });

  it('should delete generation batch with thumbnails', async () => {
    const mockBatchId = 'batch-123';
    const mockThumbnailUrls = ['thumb1.jpg', 'thumb2.jpg', 'thumb3.jpg'];
    const mockDeletedBatch: GenerationBatchItem = createDeletedBatch(mockBatchId);

    const mockDelete = vi.fn().mockResolvedValue({
      deletedBatch: mockDeletedBatch,
      filesToDelete: mockThumbnailUrls,
    });
    const mockDeleteFiles = vi.fn().mockResolvedValue(true);

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(mockDeletedBatch),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    expect(result).toEqual(mockDeletedBatch);
    expect(mockDelete).toHaveBeenCalledWith(mockBatchId, serverDBEnv.REMOVE_GLOBAL_FILE);
    expect(mockDeleteFiles).toHaveBeenCalledWith(mockThumbnailUrls);
  });

  it('should still return deleted batch when thumbnail deletion fails', async () => {
    const mockBatchId = 'batch-123';
    const mockThumbnailUrls = ['thumb1.jpg', 'thumb2.jpg'];
    const mockDeletedBatch: GenerationBatchItem = createDeletedBatch(mockBatchId);

    const mockDelete = vi.fn().mockResolvedValue({
      deletedBatch: mockDeletedBatch,
      filesToDelete: mockThumbnailUrls,
    });

    // Mock thumbnail deletion to fail
    const mockDeleteFiles = vi.fn().mockRejectedValue(new Error('S3 thumbnail deletion failed'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(function () {});

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(mockDeletedBatch),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    // Database deletion should succeed even if thumbnail deletion fails
    expect(result).toEqual(mockDeletedBatch);
    expect(mockDelete).toHaveBeenCalledWith(mockBatchId, serverDBEnv.REMOVE_GLOBAL_FILE);
    expect(mockDeleteFiles).toHaveBeenCalledWith(mockThumbnailUrls);
    expect(consoleSpy).toHaveBeenCalledWith('Failed to delete files from S3:', expect.any(Error));

    consoleSpy.mockRestore();
  });

  it('should return undefined when deleting non-existent batch', async () => {
    const mockBatchId = 'non-existent-batch';

    const mockDelete = vi.fn().mockResolvedValue(undefined);
    const mockDeleteFiles = vi.fn();

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(undefined),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    expect(result).toBeUndefined();
    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockDeleteFiles).not.toHaveBeenCalled(); // no files to delete
  });

  it('should handle large number of thumbnails deletion', async () => {
    const mockBatchId = 'batch-with-many-thumbnails';
    // Simulate a batch with many thumbnails
    const mockThumbnailUrls = Array.from({ length: 50 }, (_, i) => `thumb${i + 1}.jpg`);
    const mockDeletedBatch: GenerationBatchItem = createDeletedBatch(
      mockBatchId,
      'Batch with many generations',
    );

    const mockDelete = vi.fn().mockResolvedValue({
      deletedBatch: mockDeletedBatch,
      filesToDelete: mockThumbnailUrls,
    });
    const mockDeleteFiles = vi.fn().mockResolvedValue(true);

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(mockDeletedBatch),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    expect(result).toEqual(mockDeletedBatch);
    expect(mockDelete).toHaveBeenCalledWith(mockBatchId, serverDBEnv.REMOVE_GLOBAL_FILE);
    expect(mockDeleteFiles).toHaveBeenCalledWith(mockThumbnailUrls);
    expect(mockDeleteFiles).toHaveBeenCalledTimes(1);
  });

  it('should handle empty generation batches result', async () => {
    const mockQuery = vi.fn().mockResolvedValue([]);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        queryGenerationBatchesByTopicIdWithGenerations: mockQuery,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);

    const result = await caller.getGenerationBatches({ topicId: 'non-existent-topic' });

    expect(result).toEqual([]);
    expect(mockQuery).toHaveBeenCalledWith('non-existent-topic');
  });

  it('should handle query error gracefully', async () => {
    const mockQuery = vi.fn().mockRejectedValue(new Error('Database connection failed'));
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        queryGenerationBatchesByTopicIdWithGenerations: mockQuery,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);

    await expect(caller.getGenerationBatches({ topicId: 'topic-1' })).rejects.toThrow(
      'Database connection failed',
    );
    expect(mockQuery).toHaveBeenCalledWith('topic-1');
  });

  it('should handle partial thumbnail deletion failure gracefully', async () => {
    const mockBatchId = 'batch-123';
    const mockThumbnailUrls = ['thumb1.jpg', 'thumb2.jpg', 'thumb3.jpg'];
    const mockDeletedBatch: GenerationBatchItem = createDeletedBatch(mockBatchId);

    const mockDelete = vi.fn().mockResolvedValue({
      deletedBatch: mockDeletedBatch,
      filesToDelete: mockThumbnailUrls,
    });

    // Mock partial failure - some thumbnails could not be deleted
    const mockDeleteFiles = vi
      .fn()
      .mockRejectedValue(new Error('Some thumbnails could not be deleted from S3'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(function () {});

    mockDeleteBatch(mockDelete);
    vi.mocked(GenerationBatchModel).mockImplementation(function () {
      return {
        findById: vi.fn().mockResolvedValue(mockDeletedBatch),
      } as any;
    });

    vi.mocked(FileService).mockImplementation(function () {
      return {
        deleteFiles: mockDeleteFiles,
      } as any;
    });

    const caller = generationBatchRouter.createCaller(mockCtx);
    const result = await caller.deleteGenerationBatch({ batchId: mockBatchId });

    // Even with partial thumbnail deletion failure, batch deletion should succeed
    expect(result).toEqual(mockDeletedBatch);
    expect(mockDelete).toHaveBeenCalledWith(mockBatchId, serverDBEnv.REMOVE_GLOBAL_FILE);
    expect(mockDeleteFiles).toHaveBeenCalledWith(mockThumbnailUrls);
    expect(consoleSpy).toHaveBeenCalledWith('Failed to delete files from S3:', expect.any(Error));

    consoleSpy.mockRestore();
  });

  describe('getGenerationBatches latency enrichment', () => {
    const mockBatches = [
      { id: 'batch-1', model: 'model-a', provider: 'provider-1', generations: [] },
      { id: 'batch-2', model: 'model-b', provider: 'provider-1', generations: [] },
    ];

    it('should skip latency enrichment when type is image', async () => {
      const mockQuery = vi.fn().mockResolvedValue(mockBatches);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { queryGenerationBatchesByTopicIdWithGenerations: mockQuery } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });

      const caller = generationBatchRouter.createCaller(mockCtx);
      const result = await caller.getGenerationBatches({ topicId: 'topic-1', type: 'image' });

      expect(result).toEqual(mockBatches);
      expect(getVideoAvgLatencies).not.toHaveBeenCalled();
    });

    it('should skip latency enrichment when type is omitted', async () => {
      const mockQuery = vi.fn().mockResolvedValue(mockBatches);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { queryGenerationBatchesByTopicIdWithGenerations: mockQuery } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });

      const caller = generationBatchRouter.createCaller(mockCtx);
      const result = await caller.getGenerationBatches({ topicId: 'topic-1' });

      expect(result).toEqual(mockBatches);
      expect(getVideoAvgLatencies).not.toHaveBeenCalled();
    });

    it('should enrich batches with latency when type is video', async () => {
      const mockQuery = vi.fn().mockResolvedValue(mockBatches);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { queryGenerationBatchesByTopicIdWithGenerations: mockQuery } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });
      vi.mocked(getVideoAvgLatencies).mockResolvedValue(
        new Map([
          ['provider-1\0model-a', 120_000],
          ['provider-1\0model-b', 180_000],
        ]),
      );

      const caller = generationBatchRouter.createCaller(mockCtx);
      const result = await caller.getGenerationBatches({ topicId: 'topic-1', type: 'video' });

      expect(result).toEqual([
        { ...mockBatches[0], avgLatencyMs: 120_000 },
        { ...mockBatches[1], avgLatencyMs: 180_000 },
      ]);
    });

    it('should resolve every batch latency in one lookup', async () => {
      const sameModelBatches = [
        { id: 'batch-1', model: 'model-a', provider: 'provider-1', generations: [] },
        { id: 'batch-2', model: 'model-a', provider: 'provider-1', generations: [] },
        { id: 'batch-3', model: 'model-a', provider: 'provider-1', generations: [] },
      ];
      const mockQuery = vi.fn().mockResolvedValue(sameModelBatches);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { queryGenerationBatchesByTopicIdWithGenerations: mockQuery } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });
      vi.mocked(getVideoAvgLatencies).mockResolvedValue(
        new Map([['provider-1\0model-a', 100_000]]),
      );

      const caller = generationBatchRouter.createCaller(mockCtx);
      const result = await caller.getGenerationBatches({ topicId: 'topic-1', type: 'video' });

      expect(getVideoAvgLatencies).toHaveBeenCalledTimes(1);
      expect(result.map((batch: any) => batch.avgLatencyMs)).toEqual([100_000, 100_000, 100_000]);
    });

    it('should fallback to null when latency is unavailable', async () => {
      const mockQuery = vi.fn().mockResolvedValue([mockBatches[0]]);
      vi.mocked(GenerationBatchModel).mockImplementation(function () {
        return { queryGenerationBatchesByTopicIdWithGenerations: mockQuery } as any;
      });
      vi.mocked(FileService).mockImplementation(function () {
        return {} as any;
      });
      vi.mocked(getVideoAvgLatencies).mockResolvedValue(new Map());

      const caller = generationBatchRouter.createCaller(mockCtx);
      const result = await caller.getGenerationBatches({ topicId: 'topic-1', type: 'video' });

      expect(result).toEqual([{ ...mockBatches[0], avgLatencyMs: null }]);
    });
  });
});
