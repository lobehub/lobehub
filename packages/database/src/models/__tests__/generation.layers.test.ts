// @vitest-environment node
import type { ImageGenerationAsset } from '@lobechat/types';
import { AsyncTaskStatus, FileSource } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileService } from '@/server/services/file';

import { getTestDB } from '../../core/getTestDB';
import type { GenerationWithAsyncTask } from '../../schemas';
import { files, generationBatches, generations, generationTopics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { GenerationModel } from '../generation';

const serverDB: LobeChatDatabase = await getTestDB();

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

const userId = 'generation-layers-user';
const otherUserId = 'generation-layers-other-user';

const getFullFileUrl = vi.fn(async (url: string) => `https://cdn.test/${url}`);
const createModel = (ownerId: string) => {
  const model = new GenerationModel(serverDB, ownerId);
  model['fileService'] = {
    getFileAccessUrl: async ({ url }: { url: string }) => `https://cdn.test/${url}`,
    getFullFileUrl,
  } as unknown as FileService;
  return model;
};

const layeredAsset: ImageGenerationAsset = {
  height: 4,
  layers: [
    { height: 4, thumbnailUrl: 'layer-0_thumb.webp', url: 'layer-0.jpg', width: 4 },
    { height: 4, thumbnailUrl: 'layer-1_thumb.webp', url: 'layer-1.png', width: 4 },
  ],
  thumbnailUrl: 'composite_thumb.webp',
  type: 'image',
  url: 'composite.png',
  width: 4,
};

const seed = async (ownerId: string, suffix: string, asset: ImageGenerationAsset) => {
  await serverDB.insert(generationTopics).values({ id: `topic-${suffix}`, userId: ownerId });
  await serverDB.insert(generationBatches).values({
    config: {},
    generationTopicId: `topic-${suffix}`,
    id: `batch-${suffix}`,
    model: 'gemini-nano-banana-3:image',
    prompt: 'split it',
    provider: 'lobehub',
    userId: ownerId,
  });
  await serverDB.insert(files).values({
    fileType: 'image/png',
    id: `file-${suffix}`,
    name: 'composite.png',
    size: 1,
    source: FileSource.ImageGeneration,
    url: asset.url!,
    userId: ownerId,
  });
  await serverDB.insert(generations).values({
    asset,
    fileId: `file-${suffix}`,
    generationBatchId: `batch-${suffix}`,
    id: `gen-${suffix}`,
    userId: ownerId,
  });
};

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

describe('GenerationModel layers', () => {
  it('collects the thumbnail and layer keys owned by generations of the given files', async () => {
    await seed(userId, 'mine', layeredAsset);

    const keys = await createModel(userId).findOwnedStorageKeysByFileIds(['file-mine']);

    expect(keys.sort()).toEqual(
      [
        'composite_thumb.webp',
        'layer-0.jpg',
        'layer-0_thumb.webp',
        'layer-1.png',
        'layer-1_thumb.webp',
      ].sort(),
    );
  });

  it('skips a thumbnail that is the main file itself and other users generations', async () => {
    await seed(userId, 'same-thumb', {
      thumbnailUrl: 'single.png',
      type: 'image',
      url: 'single.png',
    });
    await seed(otherUserId, 'theirs', layeredAsset);

    const model = createModel(userId);

    expect(await model.findOwnedStorageKeysByFileIds(['file-same-thumb'])).toEqual([]);
    expect(await model.findOwnedStorageKeysByFileIds(['file-theirs'])).toEqual([]);
    expect(await model.findOwnedStorageKeysByFileIds([])).toEqual([]);
  });

  it('resolves layer storage keys to URLs when reading a generation', async () => {
    const model = createModel(userId);

    const result = await model.transformGeneration({
      asset: structuredClone(layeredAsset),
      asyncTask: { error: null, id: 'task', status: AsyncTaskStatus.Success },
      asyncTaskId: 'task',
      createdAt: new Date(),
      fileId: 'file-id',
      id: 'gen',
      seed: null,
    } as unknown as GenerationWithAsyncTask);

    expect((result.asset as ImageGenerationAsset).layers).toEqual([
      {
        height: 4,
        thumbnailUrl: 'https://cdn.test/layer-0_thumb.webp',
        url: 'https://cdn.test/layer-0.jpg',
        width: 4,
      },
      {
        height: 4,
        thumbnailUrl: 'https://cdn.test/layer-1_thumb.webp',
        url: 'https://cdn.test/layer-1.png',
        width: 4,
      },
    ]);
  });
});
