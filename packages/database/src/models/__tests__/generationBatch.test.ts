// @vitest-environment node
import type { GenerationConfig } from '@lobechat/types';
import { AsyncTaskStatus } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileService } from '@/server/services/file';

import { getTestDB } from '../../core/getTestDB';
import type { NewGenerationBatch } from '../../schemas';
import { generationBatches, generations, generationTopics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import type { GenerationModel } from '../generation';
import { GenerationBatchModel } from '../generationBatch';

const serverDB: LobeChatDatabase = await getTestDB();

// Mock FileService
const mockGetFullFileUrl = vi.fn();
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      getFullFileUrl: mockGetFullFileUrl,
    };
  }),
}));

const mockTransformGeneration = vi.fn();

// Server-DB test files share one module cache per worker (`isolate: false`), so
// another file's `@/server/services/file` mock can win over the one above (the
// generationDeletion tests return raw keys). Stub collaborators on each instance.
const createModel = (ownerId: string, scopeWorkspaceId?: string) => {
  const model = new GenerationBatchModel(serverDB, ownerId, scopeWorkspaceId);
  model['fileService'] = { getFullFileUrl: mockGetFullFileUrl } as unknown as FileService;
  model['generationModel'] = {
    transformGeneration: mockTransformGeneration,
  } as unknown as GenerationModel;
  return model;
};

const userId = 'generation-batch-test-user-id';
const otherUserId = 'other-user-id';
const workspaceId = 'generation-batch-workspace';
const generationBatchModel = createModel(userId);

// Test data
const testTopic = {
  id: 'test-topic-id',
  userId,
  title: 'Test Generation Topic',
  coverUrl: null,
};

const testBatch: NewGenerationBatch = {
  userId, // Required by schema, but will be overridden by model
  generationTopicId: 'test-topic-id',
  provider: 'test-provider',
  model: 'test-model',
  prompt: 'Test prompt for image generation',
  width: 1024,
  height: 1024,
  config: {
    prompt: 'Test prompt for image generation',
    imageUrls: ['image1.jpg', 'image2.jpg'],
    width: 1024,
    height: 1024,
  } as GenerationConfig,
};

const testGeneration = {
  id: 'test-gen-id',
  generationBatchId: 'test-batch-id',
  asyncTaskId: null, // Use null instead of invalid foreign key
  fileId: null, // Use null instead of invalid foreign key
  seed: 12345,
  asset: {
    type: 'image',
    url: 'asset-url.jpg',
    thumbnailUrl: 'thumbnail-url.jpg',
    width: 1024,
    height: 1024,
  },
  userId,
};

beforeEach(async () => {
  // Clear all mocks
  vi.clearAllMocks();

  // Setup mock return values
  mockGetFullFileUrl.mockImplementation((url: string) => `https://example.com/${url}`);
  mockTransformGeneration.mockResolvedValue({
    id: testGeneration.id,
    asset: {
      url: 'https://example.com/asset-url.jpg',
      thumbnailUrl: 'https://example.com/thumbnail-url.jpg',
      width: 1024,
      height: 1024,
    },
    seed: testGeneration.seed,
    createdAt: new Date(),
    asyncTaskId: testGeneration.asyncTaskId,
    task: {
      id: testGeneration.asyncTaskId,
      status: AsyncTaskStatus.Success,
    },
  });

  // Clear database and create test users
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Generation Batch Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });

  // Create test topic
  await serverDB.insert(generationTopics).values(testTopic);
});

afterEach(async () => {
  // Clean up database
  await serverDB.delete(users);
});

describe('GenerationBatchModel', () => {
  describe('create', () => {
    it('should create a new generation batch', async () => {
      const result = await generationBatchModel.create(testBatch);

      expect(result.id).toBeDefined();
      expect(result).toMatchObject({
        ...testBatch,
        userId,
      });

      // Verify in database
      const dbBatch = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, result.id),
      });
      expect(dbBatch).toMatchObject({
        ...testBatch,
        userId,
      });
    });

    it('should automatically set userId when creating batch', async () => {
      // Create batch data without userId to test auto-assignment
      const batchWithoutUserId = {
        generationTopicId: 'test-topic-id',
        provider: 'test-provider',
        model: 'test-model',
        prompt: 'Test prompt for image generation',
        width: 1024,
        height: 1024,
        config: {
          prompt: 'Test prompt for image generation',
          imageUrls: ['image1.jpg', 'image2.jpg'],
          width: 1024,
          height: 1024,
        } as GenerationConfig,
      };

      const result = await generationBatchModel.create(batchWithoutUserId as NewGenerationBatch);

      expect(result.userId).toBe(userId);
    });
  });

  describe('findById', () => {
    it('should find a generation batch by id', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      const result = await generationBatchModel.findById(createdBatch.id);

      expect(result).toMatchObject({
        id: createdBatch.id,
        ...testBatch,
        userId,
      });
    });

    it('should return undefined for non-existent batch', async () => {
      const result = await generationBatchModel.findById('non-existent-id');
      expect(result).toBeUndefined();
    });

    it('should NOT find batches from other users', async () => {
      // Create batch for other user
      const [otherUserBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId: otherUserId })
        .returning();

      const result = await generationBatchModel.findById(otherUserBatch.id);
      expect(result).toBeUndefined();
    });
  });

  describe('findByTopicId', () => {
    it('should find batches by topic id', async () => {
      // Create multiple batches for the topic with explicit timestamps
      const oldDate = new Date('2024-01-01T10:00:00Z');
      const newDate = new Date('2024-01-02T10:00:00Z');

      const batch1 = { ...testBatch, prompt: 'First batch', userId, createdAt: oldDate };
      const batch2 = { ...testBatch, prompt: 'Second batch', userId, createdAt: newDate };

      await serverDB.insert(generationBatches).values([batch1, batch2]);

      const results = await generationBatchModel.findByTopicId(testTopic.id);

      expect(results).toHaveLength(2);
      expect(results[0].prompt).toBe('Second batch'); // Latest first (desc order)
      expect(results[1].prompt).toBe('First batch');
    });

    it('should only return batches for current user', async () => {
      // Create batches for both users
      await serverDB.insert(generationBatches).values([
        { ...testBatch, userId, prompt: 'User batch' },
        { ...testBatch, userId: otherUserId, prompt: 'Other user batch' },
      ]);

      const results = await generationBatchModel.findByTopicId(testTopic.id);

      expect(results).toHaveLength(1);
      expect(results[0].prompt).toBe('User batch');
    });

    it('should return empty array when no batches exist for topic', async () => {
      const results = await generationBatchModel.findByTopicId('non-existent-topic');
      expect(results).toHaveLength(0);
    });

    it('should not return batches from another member private workspace topic', async () => {
      await serverDB.insert(generationTopics).values({
        id: 'private-topic-in-workspace',
        title: 'Private Workspace Topic',
        type: 'image',
        userId,
        visibility: 'private',
        workspaceId,
      });
      await serverDB.insert(generationBatches).values({
        ...testBatch,
        id: 'private-topic-batch',
        generationTopicId: 'private-topic-in-workspace',
        userId,
        workspaceId,
      });

      const otherMemberModel = createModel(otherUserId, workspaceId);
      const results = await otherMemberModel.findByTopicId('private-topic-in-workspace');

      expect(results).toHaveLength(0);
    });
  });

  describe('findByTopicIdWithGenerations', () => {
    it('should find batches with their generations', async () => {
      // Create batch
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create generations for the batch
      await serverDB.insert(generations).values([
        { ...testGeneration, generationBatchId: createdBatch.id },
        { ...testGeneration, id: 'gen2', generationBatchId: createdBatch.id },
      ]);

      const results = await generationBatchModel.findByTopicIdWithGenerations(testTopic.id);

      expect(results).toHaveLength(1);
      expect(results[0].generations).toHaveLength(2);
      // Generations are ordered by createdAt ASC, then by id ASC
      // Since both have same createdAt, 'gen2' comes before 'test-gen-id' alphabetically
      expect(results[0].generations[0].id).toBe('gen2');
    });

    it('should order generations by createdAt and id', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create generations with different timestamps
      const oldDate = new Date('2024-01-01');
      const newDate = new Date('2024-01-02');

      await serverDB.insert(generations).values([
        {
          ...testGeneration,
          id: 'gen-new',
          generationBatchId: createdBatch.id,
          createdAt: newDate,
        },
        {
          ...testGeneration,
          id: 'gen-old',
          generationBatchId: createdBatch.id,
          createdAt: oldDate,
        },
      ]);

      const results = await generationBatchModel.findByTopicIdWithGenerations(testTopic.id);

      expect(results[0].generations[0].id).toBe('gen-old');
      expect(results[0].generations[1].id).toBe('gen-new');
    });

    it('should NOT include generations from other users', async () => {
      // Create batch for current user
      const [userBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create batch for other user
      const [otherBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId: otherUserId })
        .returning();

      // Create generations for both batches
      await serverDB.insert(generations).values([
        { ...testGeneration, generationBatchId: userBatch.id, userId },
        {
          ...testGeneration,
          id: 'other-gen',
          generationBatchId: otherBatch.id,
          userId: otherUserId,
        },
      ]);

      const results = await generationBatchModel.findByTopicIdWithGenerations(testTopic.id);

      expect(results).toHaveLength(1);
      expect(results[0].id).toBe(userBatch.id);
    });

    it('should not include batches when the parent workspace topic is private to another member', async () => {
      await serverDB.insert(generationTopics).values({
        id: 'private-topic-with-generations',
        title: 'Private Topic with Generations',
        type: 'image',
        userId,
        visibility: 'private',
        workspaceId,
      });
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          id: 'private-topic-with-generations-batch',
          generationTopicId: 'private-topic-with-generations',
          userId,
          workspaceId,
        })
        .returning();
      await serverDB.insert(generations).values({
        ...testGeneration,
        generationBatchId: createdBatch.id,
        userId,
        workspaceId,
      });

      const otherMemberModel = createModel(otherUserId, workspaceId);
      const results = await otherMemberModel.findByTopicIdWithGenerations(
        'private-topic-with-generations',
      );

      expect(results).toHaveLength(0);
    });
  });

  describe('queryGenerationBatchesByTopicIdWithGenerations', () => {
    it('should return transformed batches with generations', async () => {
      // Create batch
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create generation
      await serverDB
        .insert(generations)
        .values([{ ...testGeneration, generationBatchId: createdBatch.id }]);

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        id: createdBatch.id,
        provider: testBatch.provider,
        model: testBatch.model,
        prompt: testBatch.prompt,
        width: testBatch.width,
        height: testBatch.height,
        generations: expect.any(Array),
      });

      // Verify FileService was called for config imageUrls
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('image1.jpg');
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('image2.jpg');

      // Verify GenerationModel.transformGeneration was called
      expect(mockTransformGeneration).toHaveBeenCalledTimes(1);
    });

    it('should transform config imageUrls through FileService', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { imageUrls: ['url1.jpg', 'url2.jpg'] },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        imageUrls: ['https://example.com/url1.jpg', 'https://example.com/url2.jpg'],
      });
    });

    it('should transform single config imageUrl through FileService', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { imageUrl: 'single-image.jpg', prompt: 'test prompt' },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        imageUrl: 'https://example.com/single-image.jpg',
        prompt: 'test prompt',
      });
    });

    it('should transform both imageUrl and imageUrls when both are present', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: {
            imageUrl: 'single-image.jpg',
            imageUrls: ['url1.jpg', 'url2.jpg'],
            prompt: 'test prompt',
          },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        imageUrl: 'https://example.com/single-image.jpg',
        imageUrls: ['https://example.com/url1.jpg', 'https://example.com/url2.jpg'],
        prompt: 'test prompt',
      });
    });

    it('should transform config endImageUrl through FileService', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { endImageUrl: 'end-frame.jpg', prompt: 'test video prompt' },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        endImageUrl: 'https://example.com/end-frame.jpg',
        prompt: 'test video prompt',
      });
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('end-frame.jpg');
    });

    it('should transform config referenceAudioUrl through FileService', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { prompt: 'cover in jazz', referenceAudioUrl: 'music/reference.mp3' },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        prompt: 'cover in jazz',
        referenceAudioUrl: 'https://example.com/music/reference.mp3',
      });
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('music/reference.mp3');
    });

    it('should transform config with both imageUrl and endImageUrl through FileService', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: {
            imageUrl: 'start-frame.jpg',
            endImageUrl: 'end-frame.jpg',
            prompt: 'test video prompt',
          },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({
        imageUrl: 'https://example.com/start-frame.jpg',
        endImageUrl: 'https://example.com/end-frame.jpg',
        prompt: 'test video prompt',
      });
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('start-frame.jpg');
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('end-frame.jpg');
    });

    it('should handle config without imageUrls', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { otherField: 'value' },
        })
        .returning();

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results[0].config).toEqual({ otherField: 'value' });
      expect(mockGetFullFileUrl).not.toHaveBeenCalled();
    });

    it('should return empty array when no batches exist', async () => {
      const results =
        await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
          'non-existent-topic',
        );
      expect(results).toHaveLength(0);
    });

    it('should handle batches without generations', async () => {
      await serverDB.insert(generationBatches).values({ ...testBatch, userId });

      const results = await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(
        testTopic.id,
      );

      expect(results).toHaveLength(1);
      expect(results[0].generations).toHaveLength(0);
    });
  });

  describe('delete', () => {
    it('returns undefined if a concurrent delete removes the batch after it was read', async () => {
      const [batch] = await serverDB.insert(generationBatches).values(testBatch).returning();
      const query = serverDB.query.generationBatches.findFirst.bind(
        serverDB.query.generationBatches,
      );
      const spy = vi
        .spyOn(serverDB.query.generationBatches, 'findFirst')
        .mockImplementationOnce(async (...args) => {
          const snapshot = await query(...args);
          await serverDB.delete(generationBatches).where(eq(generationBatches.id, batch.id));
          return snapshot;
        });
      try {
        await expect(generationBatchModel.delete(batch.id)).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    });

    it('should delete a generation batch and return batch data with its generations', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create generation with thumbnail URL
      await serverDB.insert(generations).values({
        ...testGeneration,
        generationBatchId: createdBatch.id,
        asset: {
          type: 'image',
          url: 'asset-url.jpg',
          thumbnailUrl: 'thumbnail-url.jpg',
          width: 1024,
          height: 1024,
        },
      });

      const result = await generationBatchModel.delete(createdBatch.id);

      // Verify return value structure
      expect(result).toBeDefined();
      expect(result!.deletedBatch).toMatchObject({
        id: createdBatch.id,
        ...testBatch,
        userId,
      });
      expect(result!.generations).toEqual([
        {
          asset: expect.objectContaining({
            thumbnailUrl: 'thumbnail-url.jpg',
            url: 'asset-url.jpg',
          }),
          fileId: null,
        },
      ]);

      // Verify batch was actually deleted from database
      const deletedBatch = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, createdBatch.id),
      });
      expect(deletedBatch).toBeUndefined();
    });

    it('should delete a video generation batch and return its full asset', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      await serverDB.insert(generations).values({
        ...testGeneration,
        generationBatchId: createdBatch.id,
        asset: {
          coverUrl: 'cover.jpg',
          duration: 5,
          height: 720,
          thumbnailUrl: 'thumbnail.jpg',
          type: 'video',
          url: 'video.mp4',
          width: 1280,
        },
      });

      const result = await generationBatchModel.delete(createdBatch.id);

      expect(result).toBeDefined();
      expect(result!.generations).toEqual([
        {
          asset: expect.objectContaining({
            coverUrl: 'cover.jpg',
            thumbnailUrl: 'thumbnail.jpg',
            url: 'video.mp4',
          }),
          fileId: null,
        },
      ]);

      const deletedBatch = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, createdBatch.id),
      });
      expect(deletedBatch).toBeUndefined();
    });

    it('should return every generation the batch took with it', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create multiple generations with different thumbnail URLs
      await serverDB.insert(generations).values([
        {
          ...testGeneration,
          id: 'gen1',
          generationBatchId: createdBatch.id,
          asset: {
            type: 'image',
            url: 'asset1.jpg',
            thumbnailUrl: 'thumbnail1.jpg',
            width: 1024,
            height: 1024,
          },
        },
        {
          ...testGeneration,
          id: 'gen2',
          generationBatchId: createdBatch.id,
          asset: {
            type: 'image',
            url: 'asset2.jpg',
            thumbnailUrl: 'thumbnail2.jpg',
            width: 1024,
            height: 1024,
          },
        },
      ]);

      const result = await generationBatchModel.delete(createdBatch.id);

      expect(result).toBeDefined();
      expect(result!.generations).toHaveLength(2);
      expect(result!.generations).toEqual(
        expect.arrayContaining([
          { asset: expect.objectContaining({ url: 'asset1.jpg' }), fileId: null },
          { asset: expect.objectContaining({ url: 'asset2.jpg' }), fileId: null },
        ]),
      );
    });

    it('should return no generations for an empty batch', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      const result = await generationBatchModel.delete(createdBatch.id);

      expect(result).toBeDefined();
      expect(result!.deletedBatch.id).toBe(createdBatch.id);
      expect(result!.generations).toEqual([]);
    });

    it('should return undefined when trying to delete non-existent batch', async () => {
      const result = await generationBatchModel.delete('non-existent-id');
      expect(result).toBeUndefined();
    });

    it('should return undefined when trying to delete batch from other user', async () => {
      // Create batch for other user
      const [otherUserBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId: otherUserId })
        .returning();

      // Try to delete using current user's model
      const result = await generationBatchModel.delete(otherUserBatch.id);
      expect(result).toBeUndefined();

      // Verify batch still exists
      const stillExists = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, otherUserBatch.id),
      });
      expect(stillExists).toBeDefined();
    });

    it('should not delete a batch from another member private workspace topic', async () => {
      await serverDB.insert(generationTopics).values({
        id: 'private-topic-delete',
        title: 'Private Topic Delete',
        type: 'image',
        userId,
        visibility: 'private',
        workspaceId,
      });
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          id: 'private-topic-delete-batch',
          generationTopicId: 'private-topic-delete',
          userId,
          workspaceId,
        })
        .returning();

      const otherMemberModel = createModel(otherUserId, workspaceId);
      const result = await otherMemberModel.delete(createdBatch.id);

      expect(result).toBeUndefined();
      const stillExists = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, createdBatch.id),
      });
      expect(stillExists).toBeDefined();
    });
  });

  describe('user isolation security tests', () => {
    it('should enforce user data isolation across all methods', async () => {
      // Create batches for both users with same topic
      const userBatch = { ...testBatch, userId };
      const otherUserBatch = { ...testBatch, userId: otherUserId };

      const [userBatchCreated] = await serverDB
        .insert(generationBatches)
        .values(userBatch)
        .returning();

      const [otherUserBatchCreated] = await serverDB
        .insert(generationBatches)
        .values(otherUserBatch)
        .returning();

      // Test findById isolation
      const foundUserBatch = await generationBatchModel.findById(userBatchCreated.id);
      const foundOtherBatch = await generationBatchModel.findById(otherUserBatchCreated.id);

      expect(foundUserBatch).toBeDefined();
      expect(foundOtherBatch).toBeUndefined(); // Should not find other user's batch

      // Test findByTopicId isolation
      const topicBatches = await generationBatchModel.findByTopicId(testTopic.id);
      expect(topicBatches).toHaveLength(1);
      expect(topicBatches[0].id).toBe(userBatchCreated.id);

      // Test delete isolation - should not affect other user's data
      await generationBatchModel.delete(otherUserBatchCreated.id);
      const otherUserBatchStillExists = await serverDB.query.generationBatches.findFirst({
        where: eq(generationBatches.id, otherUserBatchCreated.id),
      });
      expect(otherUserBatchStillExists).toBeDefined(); // Should not be deleted
    });
  });

  describe('External service integration', () => {
    it('should call FileService with correct parameters', async () => {
      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { imageUrls: ['test-image.jpg'] },
        })
        .returning();

      await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(testTopic.id);

      expect(mockGetFullFileUrl).toHaveBeenCalledWith('test-image.jpg');
      expect(mockGetFullFileUrl).toHaveBeenCalledTimes(1);
    });

    it('should call GenerationModel.transformGeneration for each generation', async () => {
      const [createdBatch] = await serverDB
        .insert(generationBatches)
        .values({ ...testBatch, userId })
        .returning();

      // Create multiple generations
      await serverDB.insert(generations).values([
        { ...testGeneration, id: 'gen1', generationBatchId: createdBatch.id },
        { ...testGeneration, id: 'gen2', generationBatchId: createdBatch.id },
      ]);

      await generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(testTopic.id);

      expect(mockTransformGeneration).toHaveBeenCalledTimes(2);
    });

    it('should handle FileService errors gracefully', async () => {
      mockGetFullFileUrl.mockRejectedValue(new Error('FileService error'));

      await serverDB
        .insert(generationBatches)
        .values({
          ...testBatch,
          userId,
          config: { imageUrls: ['failing-image.jpg'] },
        })
        .returning();

      await expect(
        generationBatchModel.queryGenerationBatchesByTopicIdWithGenerations(testTopic.id),
      ).rejects.toThrow('FileService error');
    });
  });
});

describe('GenerationBatchModel guards', () => {
  it('rejects a batch for a topic the caller cannot see', async () => {
    await serverDB
      .insert(generationTopics)
      .values({ id: 'guard-foreign-topic', title: 'Not yours', userId: otherUserId });

    await expect(
      generationBatchModel.create({ ...testBatch, generationTopicId: 'guard-foreign-topic' }),
    ).rejects.toThrow('Generation topic not found');

    const rows = await serverDB
      .select()
      .from(generationBatches)
      .where(eq(generationBatches.generationTopicId, 'guard-foreign-topic'));
    expect(rows).toEqual([]);
  });

  it('returns each generation asset as stored when deleting', async () => {
    const batch = await generationBatchModel.create(testBatch);
    await serverDB.insert(generations).values([
      { asset: null, generationBatchId: batch.id, userId },
      { asset: { coverUrl: 'cover-only.png', type: 'video' }, generationBatchId: batch.id, userId },
    ]);

    const result = await generationBatchModel.delete(batch.id);

    expect(result?.deletedBatch.id).toBe(batch.id);
    expect(result?.generations).toHaveLength(2);
    expect(result?.generations).toEqual(
      expect.arrayContaining([
        { asset: null, fileId: null },
        { asset: { coverUrl: 'cover-only.png', type: 'video' }, fileId: null },
      ]),
    );
  });

  describe('queryRecentWithGenerations', () => {
    const seed = async () => {
      await serverDB.insert(generationTopics).values({ id: 'video-topic', type: 'video', userId });
      await serverDB.insert(generationTopics).values({ id: 'other-topic', userId: otherUserId });
      const at = (n: number) => new Date(`2026-01-0${n}T00:00:00Z`);
      await serverDB.insert(generationBatches).values([
        { ...testBatch, createdAt: at(1), id: 'b1' },
        { ...testBatch, createdAt: at(2), id: 'b2' },
        { ...testBatch, createdAt: at(3), generationTopicId: 'video-topic', id: 'b3' },
        {
          ...testBatch,
          createdAt: at(4),
          generationTopicId: 'other-topic',
          id: 'b4',
          userId: otherUserId,
        },
      ]);
    };

    it('lists the space newest first across topics, without other users batches', async () => {
      await seed();
      const { items, nextCursor } = await generationBatchModel.queryRecentWithGenerations({
        limit: 10,
      });
      expect(items.map((b) => b.id)).toEqual(['b3', 'b2', 'b1']);
      expect(items[0].generationTopicId).toBe('video-topic');
      expect(nextCursor).toBeNull();
    });

    it('does not lose rows whose timestamps differ only below a millisecond', async () => {
      await serverDB
        .insert(generationBatches)
        .values(['m1', 'm2', 'm3'].map((id) => ({ ...testBatch, id })));
      // Same millisecond, different microseconds: the cursor only carries milliseconds.
      await serverDB.execute(sql`update generation_batches set created_at = case id
        when 'm1' then '2026-02-01 00:00:00.123900+00'::timestamptz
        when 'm2' then '2026-02-01 00:00:00.123400+00'::timestamptz
        else '2026-02-01 00:00:00.123100+00'::timestamptz end
        where id in ('m1', 'm2', 'm3')`);

      const seen: string[] = [];
      let cursor: { createdAt: Date; id: string } | undefined;
      for (let i = 0; i < 5; i += 1) {
        const page = await generationBatchModel.queryRecentWithGenerations({ cursor, limit: 1 });
        seen.push(...page.items.map((b) => b.id));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect([...seen].sort()).toEqual(['m1', 'm2', 'm3']);
    });

    it('pages with a cursor and filters by topic type', async () => {
      await seed();
      const first = await generationBatchModel.queryRecentWithGenerations({ limit: 2 });
      expect(first.items.map((b) => b.id)).toEqual(['b3', 'b2']);
      expect(first.nextCursor?.id).toBe('b2');

      const second = await generationBatchModel.queryRecentWithGenerations({
        cursor: first.nextCursor!,
        limit: 2,
      });
      expect(second.items.map((b) => b.id)).toEqual(['b1']);
      expect(second.nextCursor).toBeNull();

      const videos = await generationBatchModel.queryRecentWithGenerations({
        limit: 10,
        type: 'video',
      });
      expect(videos.items.map((b) => b.id)).toEqual(['b3']);
    });
  });

  describe('countGenerationsByType', () => {
    const gen = (
      id: string,
      generationBatchId: string,
      type: 'image' | 'music' | 'video' | null,
      owner = userId,
      extra: Record<string, unknown> = {},
    ) => ({ generationBatchId, id, seed: 1, type, userId: owner, ...extra });

    it('counts every result of the personal space per type, not other users', async () => {
      await serverDB.insert(generationTopics).values({ id: 'video-topic', type: 'video', userId });
      await serverDB.insert(generationTopics).values({ id: 'other-topic', userId: otherUserId });
      await serverDB.insert(generationBatches).values([
        { ...testBatch, id: 'c1' },
        { ...testBatch, id: 'c2' },
        { ...testBatch, generationTopicId: 'video-topic', id: 'c3' },
        { ...testBatch, generationTopicId: 'other-topic', id: 'c4', userId: otherUserId },
      ]);
      await serverDB
        .insert(generations)
        .values([
          gen('g1', 'c1', 'image'),
          gen('g2', 'c1', 'image'),
          gen('g3', 'c2', 'image'),
          gen('g4', 'c3', 'video'),
          gen('g5', 'c4', 'image', otherUserId),
        ]);

      expect(await generationBatchModel.countGenerationsByType()).toEqual({
        image: 3,
        music: 0,
        video: 1,
      });
    });

    it('is zero for an empty space', async () => {
      expect(await generationBatchModel.countGenerationsByType()).toEqual({
        image: 0,
        music: 0,
        video: 0,
      });
    });

    it('does not mix a workspace with the personal space', async () => {
      await serverDB.insert(generationTopics).values({ id: 'ws-topic', userId, workspaceId });
      await serverDB.insert(generationBatches).values([
        { ...testBatch, id: 'p1' },
        { ...testBatch, generationTopicId: 'ws-topic', id: 'w1', workspaceId },
      ]);
      await serverDB
        .insert(generations)
        .values([gen('g1', 'p1', 'image'), gen('g2', 'w1', 'image', userId, { workspaceId })]);

      expect((await generationBatchModel.countGenerationsByType()).image).toBe(1);
      const wsModel = new GenerationBatchModel(serverDB, userId, workspaceId);
      expect((await wsModel.countGenerationsByType()).image).toBe(1);
    });

    describe('in a workspace: same set as queryRecentWithGenerations', () => {
      const seed = async () => {
        await serverDB.insert(generationTopics).values([
          { id: 'pub', userId, visibility: 'public', workspaceId },
          { id: 'mine-private', userId, visibility: 'private', workspaceId },
          { id: 'theirs-private', userId: otherUserId, visibility: 'private', workspaceId },
          {
            id: 'theirs-public',
            type: 'music',
            userId: otherUserId,
            visibility: 'public',
            workspaceId,
          },
        ]);
        await serverDB.insert(generationBatches).values(
          [
            ['b-pub', 'pub', userId],
            ['b-mp', 'mine-private', userId],
            ['b-tp', 'theirs-private', otherUserId],
            ['b-tpub', 'theirs-public', otherUserId],
          ].map(([id, generationTopicId, owner]) => ({
            ...testBatch,
            generationTopicId,
            id,
            userId: owner,
            workspaceId,
          })),
        );
        const w = { workspaceId };
        await serverDB
          .insert(generations)
          .values([
            gen('g1', 'b-pub', 'image', userId, { ...w, visibility: 'public' }),
            gen('g2', 'b-pub', 'image', otherUserId, { ...w, visibility: 'public' }),
            gen('g3', 'b-mp', 'image', userId, { ...w, visibility: 'private' }),
            gen('g4', 'b-tp', 'image', otherUserId, { ...w, visibility: 'private' }),
            gen('g5', 'b-tpub', 'music', otherUserId, { ...w, visibility: 'public' }),
          ]);
      };

      const listedGenerations = async (model: GenerationBatchModel) => {
        const { items } = await model.queryRecentWithGenerations({ limit: 100 });
        return items.reduce<Record<string, number>>((acc, item) => {
          // the model is mocked above, so count batches' generations through the DB rows
          acc[item.id] = 1;
          return acc;
        }, {});
      };

      it('counts public work of every member plus the caller own private work, never others private', async () => {
        await seed();
        const wsModel = new GenerationBatchModel(serverDB, userId, workspaceId);

        expect(await wsModel.countGenerationsByType()).toEqual({ image: 3, music: 1, video: 0 });
        // the other member sees the same public work, plus their own private topic instead of mine
        const otherModel = new GenerationBatchModel(serverDB, otherUserId, workspaceId);
        expect(await otherModel.countGenerationsByType()).toEqual({ image: 3, music: 1, video: 0 });
        // batches the list pages through: b-pub, b-mp, b-tpub for me (b-tp is another's private)
        expect(Object.keys(await listedGenerations(wsModel)).sort()).toEqual([
          'b-mp',
          'b-pub',
          'b-tpub',
        ]);
      });

      it('drops results when their topic is deleted (hard delete cascades), like the list', async () => {
        await seed();
        await serverDB.delete(generationTopics).where(eq(generationTopics.id, 'pub'));
        const wsModel = new GenerationBatchModel(serverDB, userId, workspaceId);

        expect(await wsModel.countGenerationsByType()).toEqual({ image: 1, music: 1, video: 0 });
      });

      it('leaves out trashed generations and rows not backfilled yet', async () => {
        await seed();
        await serverDB.update(generations).set({ isDeleted: true }).where(eq(generations.id, 'g1'));
        await serverDB.update(generations).set({ type: null }).where(eq(generations.id, 'g2'));
        const wsModel = new GenerationBatchModel(serverDB, userId, workspaceId);

        expect(await wsModel.countGenerationsByType()).toEqual({ image: 1, music: 1, video: 0 });
      });
    });
  });
});
