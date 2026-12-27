// @vitest-environment node
import type { ImageGenerationAsset } from '@lobechat/types';
import { AsyncTaskStatus, FileSource } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileService } from '@/server/services/file';

import { getTestDB } from '../../core/getTestDB';
import type { GenerationWithAsyncTask } from '../../schemas';
import {
  asyncTasks,
  files,
  generationBatches,
  generations,
  generationTopics,
  users,
} from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { FileModel } from '../file';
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
    getVisitorFileAccessUrl: (id: string) => `https://app.test/f/${id}`,
  } as unknown as FileService;
  return model;
};

const layeredAsset: ImageGenerationAsset = {
  height: 4,
  layers: [
    {
      fileId: 'file-layer-0',
      height: 4,
      thumbnailUrl: 'layer-0_thumb.webp',
      url: 'layer-0.jpg',
      width: 4,
    },
    {
      fileId: 'file-layer-1',
      height: 4,
      thumbnailUrl: 'layer-1_thumb.webp',
      url: 'layer-1.png',
      width: 4,
    },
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
  it('collects the thumbnails owned by generations of the given files, not the layer files', async () => {
    await seed(userId, 'mine', layeredAsset);

    const keys = await createModel(userId).findOwnedStorageKeysByFileIds(['file-mine']);

    expect(keys.sort()).toEqual(
      ['composite_thumb.webp', 'layer-0_thumb.webp', 'layer-1_thumb.webp'].sort(),
    );
  });

  it.each([false, true])(
    'stores the composite and every layer with the task’s access policy (visitor: %s)',
    async (visitor) => {
      await seed(userId, 'pending', { type: 'image', url: 'placeholder.png' });
      const [task] = await serverDB
        .insert(asyncTasks)
        .values({
          metadata: visitor ? { spendOrigin: { visitorShare: { visitorUserId: userId } } } : {},
          userId,
        })
        .returning();
      await serverDB
        .update(generations)
        .set({ asset: null, asyncTaskId: task.id, fileId: null })
        .where(eq(generations.id, 'gen-pending'));

      const layerFile = (index: number, url: string) => ({
        file: {
          fileHash: `layer-hash-${index}`,
          fileType: 'image/png',
          metadata: { generationId: 'gen-pending', layerIndex: index },
          name: `split_layer-${index}.png`,
          size: 1,
          url,
        },
        layer: { height: 4, thumbnailUrl: `${url}_thumb.webp`, url, width: 4 },
      });
      const result = await createModel(userId).createAssetAndFile(
        'gen-pending',
        { thumbnailUrl: 'composite_thumb.webp', type: 'image', url: 'composite.png' },
        {
          fileHash: 'composite-hash',
          fileType: 'image/png',
          name: 'split.png',
          size: 1,
          url: 'composite.png',
        },
        undefined,
        [layerFile(0, 'layer-0.jpg'), layerFile(1, 'layer-1.png')],
      );

      const stored = await serverDB.query.generations.findFirst({
        where: (table, { eq }) => eq(table.id, 'gen-pending'),
      });
      const layers = (stored?.asset as ImageGenerationAsset).layers!;
      expect(stored?.fileId).toBe(result?.file.id);
      expect(layers.map(({ url }) => url)).toEqual(['layer-0.jpg', 'layer-1.png']);
      for (const id of [result!.file.id, ...layers.map(({ fileId }) => fileId)]) {
        const file = await FileModel.getFileForProxy(serverDB, id);
        expect(file.visitorFileId).toBe(visitor ? id : null);
        if (visitor) expect(file).toMatchObject({ fileHash: null, visibility: 'private' });
      }
      if (visitor) {
        const transformed = await createModel(userId).transformGeneration({
          ...stored!,
          asyncTask: task,
        });
        expect(transformed.asset).toMatchObject({
          layers: layers.map(({ fileId }) => ({ url: `https://app.test/f/${fileId}` })),
          url: `https://app.test/f/${result!.file.id}`,
        });
      }

      const layerRows = await serverDB.query.files.findMany({
        where: (table, { inArray }) =>
          inArray(
            table.id,
            layers.map(({ fileId }) => fileId),
          ),
      });
      expect(
        layerRows
          .map(({ name, source, url }) => ({ name, source, url }))
          .sort((a, b) => a.url.localeCompare(b.url)),
      ).toEqual([
        { name: 'split_layer-0.png', source: FileSource.ImageGeneration, url: 'layer-0.jpg' },
        { name: 'split_layer-1.png', source: FileSource.ImageGeneration, url: 'layer-1.png' },
      ]);
    },
  );

  it('detaches the deleted layer files from their generation and returns their thumbnails', async () => {
    await seed(userId, 'mine', layeredAsset);
    await serverDB.insert(files).values(
      ['file-layer-0', 'file-layer-1'].map((id, index) => ({
        fileType: 'image/png',
        id,
        metadata: { generationId: 'gen-mine', layerIndex: index },
        name: `${id}.png`,
        size: 1,
        source: FileSource.ImageGeneration,
        url: layeredAsset.layers![index].url,
        userId,
      })),
    );
    const model = createModel(userId);

    expect(await model.detachLayerFiles(['file-layer-1'])).toEqual(['layer-1_thumb.webp']);
    const afterOne = await model.findById('gen-mine');
    expect((afterOne?.asset as ImageGenerationAsset).layers?.map(({ fileId }) => fileId)).toEqual([
      'file-layer-0',
    ]);

    expect(await model.detachLayerFiles(['file-layer-0'])).toEqual(['layer-0_thumb.webp']);
    const afterAll = await model.findById('gen-mine');
    expect(afterAll?.asset).not.toHaveProperty('layers');
    expect(afterAll?.asset).toMatchObject({ url: 'composite.png' });
  });

  it('leaves generations alone for files that are not their layers', async () => {
    await seed(userId, 'mine', layeredAsset);
    await seed(otherUserId, 'theirs', layeredAsset);
    await serverDB.insert(files).values({
      fileType: 'image/png',
      id: 'file-their-layer',
      metadata: { generationId: 'gen-theirs' },
      name: 'layer.png',
      size: 1,
      source: FileSource.ImageGeneration,
      url: 'their-layer.png',
      userId: otherUserId,
    });
    const model = createModel(userId);

    // The composite file names no generation; the other user's layer file is not ours to detach
    expect(await model.detachLayerFiles(['file-mine', 'file-their-layer'])).toEqual([]);
    expect(await model.detachLayerFiles([])).toEqual([]);
    const theirs = await createModel(otherUserId).findById('gen-theirs');
    expect((theirs?.asset as ImageGenerationAsset).layers).toHaveLength(2);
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
        fileId: 'file-layer-0',
        height: 4,
        thumbnailUrl: 'https://cdn.test/layer-0_thumb.webp',
        url: 'https://cdn.test/layer-0.jpg',
        width: 4,
      },
      {
        fileId: 'file-layer-1',
        height: 4,
        thumbnailUrl: 'https://cdn.test/layer-1_thumb.webp',
        url: 'https://cdn.test/layer-1.png',
        width: 4,
      },
    ]);
  });
});
