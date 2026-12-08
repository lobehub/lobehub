// @vitest-environment node
import type { ImageGenerationTopic } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileService } from '@/server/services/file';

import { getTestDB } from '../../core/getTestDB';
import { generationBatches, generations, generationTopics, users, workspaces } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { GenerationTopicModel } from '../generationTopic';

// Mock FileService
const mockGetFullFileUrl = vi.fn();
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {
      getFullFileUrl: mockGetFullFileUrl,
    };
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();

// Server-DB test files share one module cache per worker (`isolate: false`), so
// another file's `@/server/services/file` mock can win over the one above (the
// generationDeletion tests return raw keys). Stub collaborators on each instance.
const createModel = (ownerId: string, scopeWorkspaceId?: string) => {
  const model = new GenerationTopicModel(serverDB, ownerId, scopeWorkspaceId);
  model['fileService'] = { getFullFileUrl: mockGetFullFileUrl } as unknown as FileService;
  return model;
};

const userId = 'generation-topic-test-user';
const otherUserId = 'other-user';
const workspaceId = 'generation-topic-workspace';
const generationTopicModel = createModel(userId);

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(workspaces).values({
    id: workspaceId,
    name: 'Generation Topic Workspace',
    primaryOwnerId: userId,
    slug: workspaceId,
  });

  // Reset mocks before each test
  vi.clearAllMocks();
  mockGetFullFileUrl.mockImplementation((url: string) => `https://example.com/${url}`);
});

afterEach(async () => {
  await serverDB.delete(users);
});

describe('GenerationTopicModel', () => {
  describe('create', () => {
    it('should create a new generation topic', async () => {
      const title = 'Test Generation Topic';

      const result = await generationTopicModel.create(title);

      expect(result.id).toBeDefined();
      expect(result.title).toBe(title);
      expect(result.userId).toBe(userId);
      expect(result.coverUrl).toBeNull();
      expect(result.createdAt).toBeInstanceOf(Date);
      expect(result.updatedAt).toBeInstanceOf(Date);

      // Verify it's saved in database
      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, result.id),
      });
      expect(topic).toMatchObject({ title, userId });
    });

    it('should create a topic with empty title', async () => {
      const result = await generationTopicModel.create('');

      expect(result.id).toBeDefined();
      expect(result.title).toBe('');
      expect(result.userId).toBe(userId);
    });

    it('should create workspace topics as private by default', async () => {
      const workspaceModel = createModel(userId, workspaceId);

      const result = await workspaceModel.create('Workspace Private Topic');

      expect(result.workspaceId).toBe(workspaceId);
      expect(result.visibility).toBe('private');

      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, result.id),
      });
      expect(topic?.visibility).toBe('private');
    });
  });

  describe('queryAll', () => {
    it('should return all topics for the user ordered by updatedAt desc', async () => {
      // Create test data with different timestamps
      const now = new Date();
      const earlier = new Date(now.getTime() - 60000); // 1 minute earlier
      const earliest = new Date(now.getTime() - 120000); // 2 minutes earlier

      await serverDB.insert(generationTopics).values([
        {
          id: 'topic1',
          userId,
          title: 'Topic 1',
          updatedAt: earliest,
        },
        {
          id: 'topic2',
          userId,
          title: 'Topic 2',
          updatedAt: now,
        },
        {
          id: 'topic3',
          userId,
          title: 'Topic 3',
          updatedAt: earlier,
        },
        {
          id: 'topic4',
          userId: otherUserId,
          title: 'Other User Topic',
          updatedAt: now,
        },
      ]);

      const result = await generationTopicModel.queryAll();

      // Should return only topics for current user, ordered by updatedAt desc
      expect(result).toHaveLength(3);
      expect(result[0].id).toBe('topic2'); // most recent
      expect(result[1].id).toBe('topic3'); // middle
      expect(result[2].id).toBe('topic1'); // oldest
    });

    it('should process cover URLs through FileService', async () => {
      await serverDB.insert(generationTopics).values([
        {
          id: 'topic1',
          userId,
          title: 'Topic with cover',
          coverUrl: 'cover-image-key',
        },
        {
          id: 'topic2',
          userId,
          title: 'Topic without cover',
          coverUrl: null,
        },
      ]);

      const result = await generationTopicModel.queryAll();

      expect(result).toHaveLength(2);
      expect(result[0].coverUrl).toBe('https://example.com/cover-image-key');
      expect(result[1].coverUrl).toBeNull();

      // Verify FileService was called for the topic with coverUrl
      expect(mockGetFullFileUrl).toHaveBeenCalledWith('cover-image-key');
      expect(mockGetFullFileUrl).toHaveBeenCalledTimes(1);
    });

    it('should filter topics by type when type parameter is provided', async () => {
      await serverDB.insert(generationTopics).values([
        {
          id: 'image-topic',
          userId,
          title: 'Image Topic',
          type: 'image',
        },
        {
          id: 'video-topic',
          userId,
          title: 'Video Topic',
          type: 'video',
        },
        {
          id: 'image-topic-2',
          userId,
          title: 'Image Topic 2',
          type: 'image',
        },
      ]);

      const imageResult = await generationTopicModel.queryAll('image');

      expect(imageResult).toHaveLength(2);
      expect(imageResult.every((topic) => topic.type === 'image')).toBe(true);

      const videoResult = await generationTopicModel.queryAll('video');

      expect(videoResult).toHaveLength(1);
      expect(videoResult[0].type).toBe('video');
      expect(videoResult[0].id).toBe('video-topic');
    });

    it('should return empty array if no topics exist', async () => {
      const result = await generationTopicModel.queryAll();
      expect(result).toHaveLength(0);
    });

    it('should hide other members private workspace topics while keeping public topics visible', async () => {
      await serverDB.insert(generationTopics).values([
        {
          id: 'own-private-topic',
          title: 'Own Private Topic',
          type: 'image',
          userId,
          visibility: 'private',
          workspaceId,
        },
        {
          id: 'other-private-topic',
          title: 'Other Private Topic',
          type: 'image',
          userId: otherUserId,
          visibility: 'private',
          workspaceId,
        },
        {
          id: 'workspace-public-topic',
          title: 'Workspace Public Topic',
          type: 'image',
          userId: otherUserId,
          visibility: 'public',
          workspaceId,
        },
      ]);

      const workspaceModel = createModel(userId, workspaceId);
      const result = await workspaceModel.queryAll('image');

      expect(result.map((topic) => topic.id).toSorted()).toEqual([
        'own-private-topic',
        'workspace-public-topic',
      ]);
    });
  });

  describe('updateCoverIfEmpty', () => {
    it('should set the cover when the topic has none', async () => {
      const { id } = await generationTopicModel.create('Topic');

      const result = await generationTopicModel.updateCoverIfEmpty(id, 'cover-key');

      expect(result?.coverUrl).toBe('cover-key');
    });

    it('should keep an existing cover', async () => {
      const { id } = await generationTopicModel.create('Topic');
      await generationTopicModel.update(id, { coverUrl: 'first-cover' });

      const result = await generationTopicModel.updateCoverIfEmpty(id, 'second-cover');

      expect(result).toBeUndefined();
      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, id),
      });
      expect(topic?.coverUrl).toBe('first-cover');
    });

    it('should let only one concurrent writer set the cover', async () => {
      const { id } = await generationTopicModel.create('Topic');

      const results = await Promise.all(
        ['cover-a', 'cover-b', 'cover-c'].map((key) =>
          generationTopicModel.updateCoverIfEmpty(id, key),
        ),
      );

      const winners = results.filter(Boolean);
      expect(winners).toHaveLength(1);
      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, id),
      });
      expect(topic?.coverUrl).toBe(winners[0]!.coverUrl);
    });

    it('should not update topics of other users', async () => {
      await serverDB
        .insert(generationTopics)
        .values({ id: 'other-cover-topic', title: 'Other', userId: otherUserId });

      const result = await generationTopicModel.updateCoverIfEmpty('other-cover-topic', 'cover');

      expect(result).toBeUndefined();
    });
  });

  describe('replaceCover', () => {
    it('should set the cover and return the one it displaced', async () => {
      const { id } = await generationTopicModel.create('Topic');
      await generationTopicModel.update(id, { coverUrl: 'old-cover' });

      const result = await generationTopicModel.replaceCover(id, 'new-cover');

      expect(result?.previousCoverUrl).toBe('old-cover');
      expect(result?.topic.coverUrl).toBe('new-cover');
    });

    it('should return a null previous cover for a topic without one', async () => {
      const { id } = await generationTopicModel.create('Topic');

      const result = await generationTopicModel.replaceCover(id, 'new-cover');

      expect(result?.previousCoverUrl).toBeNull();
    });

    it('should report each displaced cover once under concurrent replacements', async () => {
      const { id } = await generationTopicModel.create('Topic');
      await generationTopicModel.update(id, { coverUrl: 'cover-0' });

      const results = await Promise.all(
        ['cover-a', 'cover-b', 'cover-c'].map((key) => generationTopicModel.replaceCover(id, key)),
      );

      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, id),
      });
      // Every cover except the final one is displaced by exactly one replacement
      expect(results.map((r) => r?.previousCoverUrl).sort()).toEqual(
        ['cover-0', 'cover-a', 'cover-b', 'cover-c']
          .filter((key) => key !== topic?.coverUrl)
          .sort(),
      );
    });

    it('should not replace the cover of other users', async () => {
      await serverDB.insert(generationTopics).values({
        coverUrl: 'theirs',
        id: 'other-replace-topic',
        title: 'Other',
        userId: otherUserId,
      });

      const result = await generationTopicModel.replaceCover('other-replace-topic', 'mine');

      expect(result).toBeUndefined();
      const topic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, 'other-replace-topic'),
      });
      expect(topic?.coverUrl).toBe('theirs');
    });
  });

  describe('update', () => {
    it('should update a generation topic', async () => {
      // Create a test topic
      const { id } = await generationTopicModel.create('Original Title');

      const updateData: Pick<Partial<ImageGenerationTopic>, 'coverUrl' | 'title'> = {
        title: 'Updated Title',
        coverUrl: 'new-cover-key',
      };

      const result = await generationTopicModel.update(id, updateData);

      expect(result).toBeDefined();
      expect(result!.id).toBe(id);
      expect(result!.title).toBe('Updated Title');
      expect(result!.coverUrl).toBe('new-cover-key');
      expect(result!.updatedAt).toBeInstanceOf(Date);

      // Verify in database
      const updatedTopic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, id),
      });
      expect(updatedTopic).toMatchObject(updateData);
    });

    it('should not update topics of other users', async () => {
      // Create a topic for another user
      const [otherUserTopic] = await serverDB
        .insert(generationTopics)
        .values({ id: 'other-topic', userId: otherUserId, title: 'Other User Topic' })
        .returning();

      const updateData: Pick<Partial<ImageGenerationTopic>, 'coverUrl' | 'title'> = {
        title: 'Hacked Title',
      };

      // Attempt to update should not affect other user's topic
      const result = await generationTopicModel.update(otherUserTopic.id, updateData);

      // Should return undefined or empty result because of user permission check
      expect(result).toBeUndefined();

      // Verify the topic remains unchanged in the database
      const unchangedTopic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, otherUserTopic.id),
      });
      expect(unchangedTopic?.title).toBe('Other User Topic');
    });

    it('should update only specified fields', async () => {
      const { id } = await generationTopicModel.create('Original Title');

      // Update only title
      const result = await generationTopicModel.update(id, { title: 'Only Title Updated' });

      expect(result).toBeDefined();
      expect(result!.title).toBe('Only Title Updated');
      expect(result!.coverUrl).toBeNull(); // Should remain unchanged
    });
  });

  describe('delete', () => {
    it('returns undefined if a concurrent delete removes the topic after it was read', async () => {
      const topic = await generationTopicModel.create('Concurrent delete');
      const query = serverDB.query.generationTopics.findFirst.bind(serverDB.query.generationTopics);
      const spy = vi
        .spyOn(serverDB.query.generationTopics, 'findFirst')
        .mockImplementationOnce(async (...args) => {
          const snapshot = await query(...args);
          await serverDB.delete(generationTopics).where(eq(generationTopics.id, topic.id));
          return snapshot;
        });
      try {
        await expect(generationTopicModel.delete(topic.id)).resolves.toBeUndefined();
      } finally {
        spy.mockRestore();
      }
    });

    it('should delete a generation topic', async () => {
      const { id } = await generationTopicModel.create('Topic to Delete');

      const result = await generationTopicModel.delete(id);

      expect(result).toBeDefined();
      const deleteResult = result!;
      expect(deleteResult.deletedTopic.id).toBe(id);
      expect(deleteResult.deletedTopic.title).toBe('Topic to Delete');
      expect(deleteResult.generations).toEqual([]);

      // Verify it's deleted from database
      const deletedTopic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, id),
      });
      expect(deletedTopic).toBeUndefined();
    });

    it('should not delete topics of other users', async () => {
      // Create a topic for another user
      const [otherUserTopic] = await serverDB
        .insert(generationTopics)
        .values({ id: 'other-topic', userId: otherUserId, title: 'Other User Topic' })
        .returning();

      // Attempt to delete should not affect other user's topic
      const result = await generationTopicModel.delete(otherUserTopic.id);

      // Should return undefined because of user permission check
      expect(result).toBeUndefined();

      // The topic should still exist in the database
      const stillExistsTopic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, otherUserTopic.id),
      });
      expect(stillExistsTopic).toBeDefined();
      expect(stillExistsTopic?.title).toBe('Other User Topic');
    });

    it('should return deleted topic data', async () => {
      const { id } = await generationTopicModel.create('Topic with Data');

      // Add some data to the topic
      await generationTopicModel.update(id, {
        title: 'Updated Topic',
        coverUrl: 'cover-key',
      });

      const result = await generationTopicModel.delete(id);

      expect(result).toBeDefined();
      const deleteResult = result!;
      expect(deleteResult.deletedTopic).toMatchObject({
        id,
        title: 'Updated Topic',
        coverUrl: 'cover-key',
        userId,
      });
    });

    it('should return undefined when trying to delete non-existent topic', async () => {
      const nonExistentId = 'non-existent-topic-id';

      const result = await generationTopicModel.delete(nonExistentId);

      // Should return undefined because topic doesn't exist
      expect(result).toBeUndefined();
    });

    it('should return undefined when trying to delete topic with invalid format id', async () => {
      const invalidId = 'invalid-format-id';

      const result = await generationTopicModel.delete(invalidId);

      // Should return undefined because topic doesn't exist with this invalid ID
      expect(result).toBeUndefined();
    });

    it('should return the video generation assets when deleting a topic', async () => {
      const { id: topicId } = await generationTopicModel.create('Topic with video generations');

      // Create a generation batch associated with this topic
      const [batch] = await serverDB
        .insert(generationBatches)
        .values({
          userId,
          generationTopicId: topicId,
          provider: 'test-provider',
          model: 'test-model',
          prompt: 'Test video generation',
          width: 1280,
          height: 720,
        })
        .returning();

      // Create a video generation with coverUrl in the asset
      await serverDB.insert(generations).values([
        {
          userId,
          generationBatchId: batch.id,
          asyncTaskId: null,
          fileId: null,
          seed: 99999,
          asset: {
            type: 'video',
            url: 'video-file.mp4',
            thumbnailUrl: 'video-thumb.jpg',
            coverUrl: 'video-cover.jpg',
            width: 1280,
            height: 720,
            duration: 5,
          },
        },
      ]);

      const result = await generationTopicModel.delete(topicId);

      expect(result).toBeDefined();
      const deleteResult = result!;

      expect(deleteResult.generations).toEqual([
        {
          asset: expect.objectContaining({
            coverUrl: 'video-cover.jpg',
            thumbnailUrl: 'video-thumb.jpg',
            url: 'video-file.mp4',
          }),
          fileId: null,
        },
      ]);
    });

    it('should return the generations of every batch when deleting a topic with data', async () => {
      // Create a topic with cover image
      const { id: topicId } = await generationTopicModel.create(
        'Topic with batches and generations',
      );
      await generationTopicModel.update(topicId, { coverUrl: 'topic-cover.jpg' });

      // Create a generation batch associated with this topic
      const [batch] = await serverDB
        .insert(generationBatches)
        .values({
          userId,
          generationTopicId: topicId,
          provider: 'test-provider',
          model: 'test-model',
          prompt: 'Test generation prompt',
          width: 1024,
          height: 1024,
        })
        .returning();

      // Create generations with asset data containing thumbnail URLs
      await serverDB.insert(generations).values([
        {
          userId,
          generationBatchId: batch.id,
          asyncTaskId: null,
          fileId: null,
          seed: 12345,
          asset: {
            type: 'image',
            thumbnailUrl: 'thumbnail1.jpg',
            originalUrl: 'original1.jpg',
            width: 1024,
            height: 1024,
          },
        },
        {
          userId,
          generationBatchId: batch.id,
          asyncTaskId: null,
          fileId: null,
          seed: 12346,
          asset: {
            type: 'image',
            thumbnailUrl: 'thumbnail2.jpg',
            originalUrl: 'original2.jpg',
            width: 1024,
            height: 1024,
          },
        },
      ]);

      // Now delete the topic - it takes its batches and generations with it
      const result = await generationTopicModel.delete(topicId);

      expect(result).toBeDefined();
      const deleteResult = result!;
      expect(deleteResult.deletedTopic.id).toBe(topicId);

      expect(deleteResult.deletedTopic.coverUrl).toBe('topic-cover.jpg');
      expect(deleteResult.generations).toHaveLength(2);
      expect(deleteResult.generations).toEqual(
        expect.arrayContaining([
          { asset: expect.objectContaining({ thumbnailUrl: 'thumbnail1.jpg' }), fileId: null },
          { asset: expect.objectContaining({ thumbnailUrl: 'thumbnail2.jpg' }), fileId: null },
        ]),
      );

      // Verify topic is actually deleted from database
      const deletedTopic = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, topicId),
      });
      expect(deletedTopic).toBeUndefined();
    });
  });

  describe('user isolation', () => {
    it('should only operate on topics belonging to the user', async () => {
      // Create topics for different users
      await serverDB.insert(generationTopics).values([
        { id: 'user1-topic1', userId, title: 'User 1 Topic 1' },
        { id: 'user1-topic2', userId, title: 'User 1 Topic 2' },
        { id: 'user2-topic1', userId: otherUserId, title: 'User 2 Topic 1' },
      ]);

      const result = await generationTopicModel.queryAll();

      // Should only return topics for the current user
      expect(result).toHaveLength(2);
      expect(result.every((topic) => topic.userId === userId)).toBe(true);
      expect(result.some((topic) => topic.title === 'User 2 Topic 1')).toBe(false);
    });
  });

  describe('edge cases', () => {
    it('should handle topics with null titles', async () => {
      await serverDB.insert(generationTopics).values({
        id: 'null-title-topic',
        userId,
        title: null,
      });

      const result = await generationTopicModel.queryAll();

      expect(result).toHaveLength(1);
      expect(result[0].title).toBeNull();
    });

    it('should handle topics with null coverUrl', async () => {
      const { id } = await generationTopicModel.create('Topic');

      const result = await generationTopicModel.update(id, { coverUrl: null });

      expect(result).toBeDefined();
      expect(result!.coverUrl).toBeNull();
    });

    it('should return undefined when updating non-existent topic', async () => {
      const nonExistentId = 'non-existent-topic';

      const updateResult = await generationTopicModel.update(nonExistentId, { title: 'New Title' });

      expect(updateResult).toBeUndefined();
    });
  });

  describe('setVisibility', () => {
    it('should flip the creator’s own public topic back to private', async () => {
      const workspaceModel = createModel(userId, workspaceId);
      const created = await workspaceModel.create('Public Topic', 'image', 'public');

      const result = await workspaceModel.setVisibility(created.id, 'private');

      expect(result?.visibility).toBe('private');
      const row = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, created.id),
      });
      expect(row?.visibility).toBe('private');
    });

    it('should carry the new visibility to the topic’s generations, and only those', async () => {
      const workspaceModel = new GenerationTopicModel(serverDB, userId, workspaceId);
      const created = await workspaceModel.create('Mirror', 'image', 'public');
      const other = await workspaceModel.create('Untouched', 'image', 'public');
      const batch = (id: string, generationTopicId: string) => ({
        generationTopicId,
        id,
        model: 'm',
        prompt: 'p',
        provider: 'p',
        userId,
        workspaceId,
      });
      await serverDB
        .insert(generationBatches)
        .values([batch('mb1', created.id), batch('mb2', other.id)]);
      const gen = (id: string, generationBatchId: string) => ({
        generationBatchId,
        id,
        type: 'image' as const,
        userId,
        visibility: 'public' as const,
        workspaceId,
      });
      await serverDB
        .insert(generations)
        .values([gen('mg1', 'mb1'), gen('mg2', 'mb1'), gen('mg3', 'mb2')]);

      await workspaceModel.setVisibility(created.id, 'private');
      const rows = await serverDB.select().from(generations).orderBy(generations.id);
      expect(rows.map((r) => r.visibility)).toEqual(['private', 'private', 'public']);

      await workspaceModel.update(created.id, { visibility: 'public' });
      const after = await serverDB.select().from(generations).orderBy(generations.id);
      expect(after.map((r) => r.visibility)).toEqual(['public', 'public', 'public']);
    });

    it('should be a no-op when the topic already sits at the target visibility', async () => {
      const workspaceModel = createModel(userId, workspaceId);
      const created = await workspaceModel.create('Already Private', 'image', 'private');
      const before = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, created.id),
      });

      const result = await workspaceModel.setVisibility(created.id, 'private');

      // No row satisfied the (id, ownership, userId, visibility=public) filter,
      // so RETURNING is empty and no row was touched.
      expect(result).toBeUndefined();
      const after = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, created.id),
      });
      expect(after?.visibility).toBe('private');
      expect(after?.updatedAt).toEqual(before?.updatedAt);
    });

    it('should refuse to flip another member’s topic', async () => {
      const ownerModel = createModel(userId, workspaceId);
      const memberModel = createModel(otherUserId, workspaceId);
      const owned = await ownerModel.create('Owner Public', 'image', 'public');

      const result = await memberModel.setVisibility(owned.id, 'private');
      expect(result).toBeUndefined();

      const row = await serverDB.query.generationTopics.findFirst({
        where: eq(generationTopics.id, owned.id),
      });
      expect(row?.visibility).toBe('public');
      expect(row?.userId).toBe(userId);
    });
  });
});

describe('GenerationTopicModel guards', () => {
  it('finds an owned topic by id and hides another user topic', async () => {
    const mine = await generationTopicModel.create('Mine');
    const theirs = await createModel(otherUserId).create('Theirs');

    await expect(generationTopicModel.findById(mine.id)).resolves.toMatchObject({
      id: mine.id,
      userId,
    });
    await expect(generationTopicModel.findById(theirs.id)).resolves.toBeUndefined();
  });

  it('publishes a private workspace topic', async () => {
    const workspaceModel = createModel(userId, workspaceId);
    const topic = await workspaceModel.create('Private', undefined, 'private');

    const updated = await workspaceModel.setVisibility(topic.id, 'public');

    expect(updated?.visibility).toBe('public');
    const row = await serverDB.query.generationTopics.findFirst({
      where: eq(generationTopics.id, topic.id),
    });
    expect(row?.visibility).toBe('public');
  });

  it('returns the generations of a topic without a cover', async () => {
    const topic = await generationTopicModel.create('No cover');
    await serverDB.insert(generationBatches).values({
      generationTopicId: topic.id,
      id: 'guard-batch',
      model: 'test-model',
      prompt: 'a cat',
      provider: 'test-provider',
      userId,
    });
    await serverDB
      .insert(generations)
      .values({ asset: { url: 'image.png' }, generationBatchId: 'guard-batch', userId });

    const result = await generationTopicModel.delete(topic.id);

    expect(result?.deletedTopic.id).toBe(topic.id);
    expect(result?.deletedTopic.coverUrl).toBeNull();
    expect(result?.generations).toEqual([{ asset: { url: 'image.png' }, fileId: null }]);
  });
});
