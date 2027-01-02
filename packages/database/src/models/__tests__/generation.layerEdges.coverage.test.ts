// @vitest-environment node
import type { ImageGenerationAsset, ImageGenerationLayer } from '@lobechat/types';
import { FileSource } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { files, generationBatches, generations, generationTopics, users } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { GenerationModel } from '../generation';

// `GenerationModel` builds a `FileService`, whose S3 client refuses to construct without a
// storage config. The methods under test only read and write the database and never touch the
// file service. Mocked exactly as every other `generation*.test.ts` does: with `isolate: false`
// the first file to load `../generation` decides which `FileService` it binds for the whole
// worker, so a file that loads the real one first breaks the later mocked suites.
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'generation-layer-edges-cov-a';

const createModel = () => new GenerationModel(serverDB, userId);

const readAsset = async (id: string) =>
  (await serverDB.query.generations.findFirst({ where: eq(generations.id, id) }))?.asset;

/** A generation, its topic/batch, and its main file, the way an image task stores them. */
const seedGeneration = async (suffix: string, asset: ImageGenerationAsset | null) => {
  await serverDB.insert(generationTopics).values({ id: `cov-a-topic-${suffix}`, userId });
  await serverDB.insert(generationBatches).values({
    config: {},
    generationTopicId: `cov-a-topic-${suffix}`,
    id: `cov-a-batch-${suffix}`,
    model: 'gemini-nano-banana-3:image',
    prompt: 'split it',
    provider: 'lobehub',
    userId,
  });
  await serverDB.insert(files).values({
    fileType: 'image/png',
    id: `cov-a-file-${suffix}`,
    name: 'composite.png',
    size: 1,
    source: FileSource.ImageGeneration,
    url: `cov-a-${suffix}.png`,
    userId,
  });
  await serverDB.insert(generations).values({
    asset,
    fileId: `cov-a-file-${suffix}`,
    generationBatchId: `cov-a-batch-${suffix}`,
    id: `cov-a-gen-${suffix}`,
    userId,
  });
};

/** A file that names a generation in its metadata, as split layer files do. */
const seedLayerFile = async (id: string, generationId: string) => {
  await serverDB.insert(files).values({
    fileType: 'image/png',
    id,
    metadata: { generationId, layerIndex: 0 },
    name: `${id}.png`,
    size: 1,
    url: `${id}.png`,
    userId,
  });
};

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId]));
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  // Topics, batches, generations and files cascade from the user.
  await serverDB.delete(users).where(inArray(users.id, [userId]));
});

describe('GenerationModel.findOwnedStorageKeysByFileIds layer edges', () => {
  it('skips a layer stored without a thumbnail key', async () => {
    await seedGeneration('nothumb', {
      layers: [
        { fileId: 'cov-a-layer-with-thumb', thumbnailUrl: 'with_thumb.webp', url: 'with.png' },
        // Stored layer JSON with no thumbnail key (thumbnail creation skipped / legacy row).
        { fileId: 'cov-a-layer-without-thumb', url: 'without.png' } as ImageGenerationLayer,
      ],
      thumbnailUrl: 'composite_thumb.webp',
      type: 'image',
      url: 'composite.png',
    });

    const keys = await createModel().findOwnedStorageKeysByFileIds(['cov-a-file-nothumb']);

    expect(keys.sort()).toEqual(['composite_thumb.webp', 'with_thumb.webp']);
  });
});

describe('GenerationModel.detachLayerFiles generations left unchanged', () => {
  it('leaves a generation without layers untouched when a file naming it is deleted', async () => {
    const asset: ImageGenerationAsset = {
      thumbnailUrl: 'plain_thumb.webp',
      type: 'image',
      url: 'plain.png',
    };
    await seedGeneration('nolayers', asset);
    await seedLayerFile('cov-a-stray-file', 'cov-a-gen-nolayers');
    const before = await serverDB.query.generations.findFirst({
      where: eq(generations.id, 'cov-a-gen-nolayers'),
    });

    const keys = await createModel().detachLayerFiles(['cov-a-stray-file']);

    expect(keys).toEqual([]);
    const after = await serverDB.query.generations.findFirst({
      where: eq(generations.id, 'cov-a-gen-nolayers'),
    });
    expect(after?.asset).toEqual(asset);
    // No write happened, so updatedAt did not move either.
    expect(after?.updatedAt.toISOString()).toBe(before?.updatedAt.toISOString());
  });

  it('leaves a generation whose asset is not stored yet untouched', async () => {
    await seedGeneration('noasset', null);
    await seedLayerFile('cov-a-early-file', 'cov-a-gen-noasset');

    const keys = await createModel().detachLayerFiles(['cov-a-early-file']);

    expect(keys).toEqual([]);
    expect(await readAsset('cov-a-gen-noasset')).toBeNull();
  });

  it('keeps every layer when the deleted file is not one of them', async () => {
    const asset: ImageGenerationAsset = {
      layers: [
        { fileId: 'cov-a-layer-0', thumbnailUrl: 'l0_thumb.webp', url: 'l0.png' },
        { fileId: 'cov-a-layer-1', thumbnailUrl: 'l1_thumb.webp', url: 'l1.png' },
      ],
      type: 'image',
      url: 'composite.png',
    };
    await seedGeneration('kept', asset);
    // A layer file from an earlier split that the current asset no longer lists.
    await seedLayerFile('cov-a-old-layer', 'cov-a-gen-kept');

    const keys = await createModel().detachLayerFiles(['cov-a-old-layer']);

    expect(keys).toEqual([]);
    expect(await readAsset('cov-a-gen-kept')).toEqual(asset);
  });
});
