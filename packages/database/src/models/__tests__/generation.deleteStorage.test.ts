// @vitest-environment node
import { FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  files,
  generationBatches,
  generations,
  generationTopics,
  globalFiles,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';
import { GenerationBatchModel } from '../generationBatch';
import { GenerationTopicModel } from '../generationTopic';

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFullFileUrl: vi.fn((url: string) => url) };
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'generation-delete-storage-user';
const otherUserId = 'generation-delete-storage-other';
const topicId = 'generation-delete-storage-topic';
const batchId = 'generation-delete-storage-batch';

const fileModel = new FileModel(serverDB, userId);

/** Seeds one generated image the way `GenerationModel.createAssetAndFile` stores it. */
const seedGeneratedImage = async (index: number, hash = `hash-${index}`) => {
  const url = `generations/images/${index}.png`;
  const thumbnailUrl = `generations/images/${index}_thumb.png`;

  const { id: fileId } = await fileModel.create(
    {
      fileHash: hash,
      fileType: 'image/png',
      name: `${index}.png`,
      size: 1000,
      source: FileSource.ImageGeneration,
      url,
    },
    true,
  );

  await serverDB.insert(generations).values({
    asset: { height: 1, thumbnailUrl, type: 'image', url, width: 1 },
    fileId,
    generationBatchId: batchId,
    id: `generation-delete-storage-gen-${index}`,
    userId,
  });

  return { fileId, thumbnailUrl, url };
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(generationTopics).values({ id: topicId, title: 'topic', userId });
  await serverDB.insert(generationBatches).values({
    generationTopicId: topicId,
    id: batchId,
    model: 'model',
    prompt: 'prompt',
    provider: 'provider',
    userId,
  });
});

afterEach(async () => {
  await serverDB.delete(users);
  await serverDB.delete(globalFiles);
});

describe('deleting generations releases file storage usage', () => {
  it('drops the generated files from usage when a generation batch is deleted', async () => {
    const first = await seedGeneratedImage(1);
    const second = await seedGeneratedImage(2);
    expect(await fileModel.countUsage()).toBe(2000);

    const result = await new GenerationBatchModel(serverDB, userId).delete(batchId);

    expect(await fileModel.countUsage()).toBe(0);
    const remaining = await serverDB.query.files.findMany({ where: eq(files.userId, userId) });
    expect(remaining).toEqual([]);
    expect(result?.filesToDelete).toEqual(
      expect.arrayContaining([first.url, first.thumbnailUrl, second.url, second.thumbnailUrl]),
    );
  });

  it('drops the generated files from usage when a generation topic is deleted', async () => {
    await seedGeneratedImage(1);
    expect(await fileModel.countUsage()).toBe(1000);

    await new GenerationTopicModel(serverDB, userId).delete(topicId);

    expect(await fileModel.countUsage()).toBe(0);
  });

  it('keeps a deduplicated object that another user still references', async () => {
    const generated = await seedGeneratedImage(1, 'shared-hash');
    await new FileModel(serverDB, otherUserId).create({
      fileHash: 'shared-hash',
      fileType: 'image/png',
      name: 'same-bytes.png',
      size: 1000,
      url: generated.url,
    });

    const result = await new GenerationBatchModel(serverDB, userId).delete(batchId);

    expect(await fileModel.countUsage()).toBe(0);
    expect(await new FileModel(serverDB, otherUserId).countUsage()).toBe(1000);
    expect(
      await serverDB.query.globalFiles.findFirst({ where: eq(globalFiles.hashId, 'shared-hash') }),
    ).toBeDefined();
    // The shared object must survive; only the thumbnail belongs to this generation alone.
    expect(result?.filesToDelete).toEqual([generated.thumbnailUrl]);
  });
});
