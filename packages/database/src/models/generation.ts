import type {
  AsyncTaskError,
  AsyncTaskStatus,
  Generation,
  GenerationAsset,
  ImageGenerationAsset,
  ImageGenerationLayer,
  MusicGenerationAsset,
  VideoGenerationAsset,
  VideoGenerationTaskMetadata,
} from '@lobechat/types';
import { FileSource } from '@lobechat/types';
import debug from 'debug';
import { and, count, desc, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { FileService } from '@/server/services/file';

import type { NewFile } from '../schemas';
import { files } from '../schemas/file';
import type {
  GenerationBatchItem,
  GenerationItem,
  GenerationWithAsyncTask,
  NewGeneration,
} from '../schemas/generation';
import { generationBatches, generations, generationTopics } from '../schemas/generation';
import type { LobeChatDatabase, Transaction } from '../type';
import type { GenerationTopicType } from '../types/generation';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';
import { FileModel } from './file';

/** Layers whose URLs are resolved at once; a decomposition has at most seven. */
const LAYER_URL_CONCURRENCY = 4;

// Create debug logger
const log = debug('lobe-image:generation-model');

export type GenerationKind = 'image' | 'music' | 'video';

/** A generation with its async task and the batch (and topic kind) it belongs to. */
export type GenerationWithBatch = GenerationWithAsyncTask & {
  batch: Pick<GenerationBatchItem, 'generationTopicId' | 'id' | 'model' | 'prompt' | 'provider'> & {
    topic: { type: string } | null;
  };
};

const BATCH_RELATION = {
  columns: { generationTopicId: true, id: true, model: true, prompt: true, provider: true },
  with: { topic: { columns: { type: true } } },
} as const;

export class GenerationModel {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;
  private fileModel: FileModel;
  private fileService: FileService;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.fileModel = new FileModel(db, userId, workspaceId);
    this.fileService = new FileService(db, userId);
  }

  private ownership = () =>
    and(
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, generations),
      exists(
        this.db
          .select({ id: generationBatches.id })
          .from(generationBatches)
          .innerJoin(generationTopics, eq(generationTopics.id, generationBatches.generationTopicId))
          .where(
            and(
              eq(generationBatches.id, generations.generationBatchId),
              buildWorkspaceWhere(
                { userId: this.userId, workspaceId: this.workspaceId },
                generationBatches,
              ),
              buildWorkspaceWhere(
                { userId: this.userId, workspaceId: this.workspaceId },
                generationTopics,
              ),
            ),
          ),
      ),
    );

  private async findTopicVisibilityByGenerationId(id: string, trx: Transaction) {
    const [result] = await trx
      .select({ visibility: generationTopics.visibility })
      .from(generations)
      .innerJoin(generationBatches, eq(generationBatches.id, generations.generationBatchId))
      .innerJoin(generationTopics, eq(generationTopics.id, generationBatches.generationTopicId))
      .where(and(eq(generations.id, id), this.ownership()))
      .limit(1);

    return result?.visibility;
  }

  async create(value: Omit<NewGeneration, 'userId'>): Promise<GenerationItem> {
    log('Creating generation: %O', {
      generationBatchId: value.generationBatchId,
      userId: this.userId,
    });

    // `type` / `visibility` mirror the owning topic; the batch must be one this caller can reach
    const [topic] = await this.db
      .select({ type: generationTopics.type, visibility: generationTopics.visibility })
      .from(generationBatches)
      .innerJoin(generationTopics, eq(generationTopics.id, generationBatches.generationTopicId))
      .where(
        and(
          eq(generationBatches.id, value.generationBatchId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            generationBatches,
          ),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            generationTopics,
          ),
        ),
      )
      .limit(1);
    if (!topic) throw new Error('Generation batch not found');
    const type = value.type ?? (topic.type as GenerationTopicType);
    const visibility = value.visibility ?? topic.visibility;

    const [result] = await this.db
      .insert(generations)
      .values(
        buildWorkspacePayload(
          { userId: this.userId, workspaceId: this.workspaceId },
          { ...value, type, visibility },
        ),
      )
      .returning();

    log('Generation created successfully: %s', result.id);
    return result;
  }

  /**
   * Point every generation of a topic at the topic's new `visibility` (generations mirror it so
   * per-space counts need no join). Called by `GenerationTopicRepo` in the same transaction that
   * flips the topic.
   */
  async syncVisibilityByTopic(topicId: string, visibility: 'private' | 'public'): Promise<void> {
    await this.db
      .update(generations)
      .set({ visibility })
      .where(
        and(
          this.workspaceId
            ? eq(generations.workspaceId, this.workspaceId)
            : isNull(generations.workspaceId),
          inArray(
            generations.generationBatchId,
            // Only batches of a topic this caller created in this space: the method carries the
            // topic owner's flip, so it must not rewrite another member's generations.
            this.db
              .select({ id: generationBatches.id })
              .from(generationBatches)
              .innerJoin(
                generationTopics,
                eq(generationTopics.id, generationBatches.generationTopicId),
              )
              .where(
                and(
                  eq(generationBatches.generationTopicId, topicId),
                  eq(generationTopics.userId, this.userId),
                  buildWorkspaceWhere(
                    { userId: this.userId, workspaceId: this.workspaceId },
                    generationTopics,
                  ),
                ),
              ),
          ),
        ),
      );
  }

  async findById(id: string): Promise<GenerationItem | undefined> {
    log('Finding generation by ID: %s for user: %s', id, this.userId);

    const result = await this.db.query.generations.findFirst({
      where: and(eq(generations.id, id), this.ownership()),
    });

    log('Generation %s: %s', id, result ? 'found' : 'not found');
    return result;
  }

  async findByIdWithAsyncTask(id: string): Promise<GenerationWithAsyncTask | undefined> {
    log('Finding generation by ID: %s for user: %s', id, this.userId);

    const result = await this.db.query.generations.findFirst({
      where: and(eq(generations.id, id), this.ownership()),
      with: {
        asyncTask: true,
      },
    });

    log('Generation %s: %s', id, result ? 'found' : 'not found');
    return result as GenerationWithAsyncTask | undefined;
  }

  /**
   * Storage keys a generation owns besides its files, for generations whose main file is in
   * `fileIds`: its thumbnail and its layers' thumbnails. Each layer image is a `files` row of
   * its own and stays in the file library.
   *
   * Deleting a file cascades to its generation row, and these keys have no `files` row of their
   * own, so callers must read them before the delete or they stay in storage forever.
   */
  async findOwnedStorageKeysByFileIds(fileIds: string[]): Promise<string[]> {
    if (fileIds.length === 0) return [];

    const rows = await this.db
      .select({ asset: generations.asset })
      .from(generations)
      .where(and(inArray(generations.fileId, fileIds), this.ownership()));

    const keys = new Set<string>();
    for (const { asset } of rows) {
      const imageAsset = asset as ImageGenerationAsset | null;
      if (imageAsset?.thumbnailUrl && imageAsset.thumbnailUrl !== imageAsset.url) {
        keys.add(imageAsset.thumbnailUrl);
      }
      for (const layer of imageAsset?.layers ?? []) {
        if (layer.thumbnailUrl) keys.add(layer.thumbnailUrl);
      }
    }
    return [...keys];
  }

  /**
   * Remove the layers whose `files` rows are about to be deleted from their generations, so the
   * layers view never shows a deleted file. Layer files name their generation in
   * `metadata.generationId`, which finds them without scanning every generation's asset.
   *
   * Call before the file delete: the lookup reads those rows, and a delete that then fails leaves
   * the file in the library rather than a layer pointing at a removed object.
   * @returns The removed layers' thumbnail keys, which nothing else owns
   */
  async detachLayerFiles(fileIds: string[]): Promise<string[]> {
    if (fileIds.length === 0) return [];

    // Locked read-modify-write: two concurrent deletes of one generation's layers would
    // otherwise each write back a snapshot that still holds the other's layer
    return this.db.transaction(async (tx: Transaction) => {
      const rows = await tx
        .select({ asset: generations.asset, id: generations.id })
        .from(generations)
        .where(
          and(
            inArray(
              generations.id,
              this.db
                .select({ id: sql<string>`${files.metadata}->>'generationId'` })
                .from(files)
                .where(inArray(files.id, fileIds)),
            ),
            this.ownership(),
          ),
        )
        .for('update');

      const detached = new Set(fileIds);
      const thumbnailKeys: string[] = [];
      for (const { asset, id } of rows) {
        const imageAsset = asset as ImageGenerationAsset | null;
        const layers = imageAsset?.layers ?? [];
        const kept = layers.filter((layer) => !detached.has(layer.fileId));
        if (!imageAsset || kept.length === layers.length) continue;

        for (const layer of layers) {
          if (detached.has(layer.fileId) && layer.thumbnailUrl)
            thumbnailKeys.push(layer.thumbnailUrl);
        }
        const { layers: _removed, ...rest } = imageAsset;
        await this.update(id, { asset: kept.length > 0 ? { ...rest, layers: kept } : rest }, tx);
      }
      return thumbnailKeys;
    });
  }

  async update(id: string, value: Partial<NewGeneration>, trx?: Transaction) {
    log('Updating generation: %s with values: %O', id, {
      asyncTaskId: value.asyncTaskId,
      hasAsset: !!value.asset,
    });

    const executeUpdate = async (tx: Transaction) => {
      return await tx
        .update(generations)
        .set({ ...value, updatedAt: new Date() })
        .where(and(eq(generations.id, id), this.ownership()));
    };

    const result = await (trx ? executeUpdate(trx) : this.db.transaction(executeUpdate));

    log('Generation %s updated successfully', id);
    return result;
  }

  async createAssetAndFile(
    id: string,
    asset: GenerationAsset | MusicGenerationAsset,
    file: Omit<NewFile, 'id' | 'userId'>,
    source: FileSource = FileSource.ImageGeneration,
    /**
     * Layers of a layer decomposition, each with its own file, so every layer shows in the file
     * library; the stored asset gets each layer's `fileId`.
     */
    layers?: {
      file: Omit<NewFile, 'id' | 'userId'>;
      layer: Omit<ImageGenerationLayer, 'fileId'>;
    }[],
  ): Promise<{ file: { id: string } } | undefined> {
    log('Creating generation asset and file with transaction: %s', id);

    return await this.db.transaction(async (tx: Transaction) => {
      const topicVisibility = await this.findTopicVisibilityByGenerationId(id, tx);
      if (!topicVisibility) return;

      // Since duplicates are very rare, we always create globalFile - checking existence first would be wasteful
      const createFile = (value: Omit<NewFile, 'id' | 'userId'>) =>
        this.fileModel.create(
          {
            ...value,
            parentId: value.parentId ?? undefined,
            source,
            ...(this.workspaceId ? { visibility: topicVisibility } : {}),
          },
          true,
          tx,
        );

      const newFile = await createFile(file);
      // Sequential: the inserts share one transaction connection
      const storedLayers: ImageGenerationLayer[] = [];
      for (const { file: layerFile, layer } of layers ?? []) {
        const { id: fileId } = await createFile(layerFile);
        storedLayers.push({ ...layer, fileId });
      }

      // Update generation with asset and fileId using the transaction-aware update method
      await this.update(
        id,
        {
          // The column type predates music; the stored JSON shape is self-describing via `type`
          asset: (storedLayers.length > 0
            ? { ...asset, layers: storedLayers }
            : asset) as GenerationAsset,
          fileId: newFile.id,
        },
        tx,
      );

      log('Generation %s updated with asset and file %s successfully', id, newFile.id);

      return {
        file: newFile,
      };
    });
  }

  /** The visible generations among `ids`, in the order of `ids`. */
  async findByIdsWithBatch(ids: string[]): Promise<GenerationWithBatch[]> {
    if (ids.length === 0) return [];

    const rows = (await this.db.query.generations.findMany({
      where: and(inArray(generations.id, ids), this.ownership()),
      with: { asyncTask: true, batch: BATCH_RELATION },
    })) as GenerationWithBatch[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => byId.get(id) ?? []);
  }

  /**
   * The caller's generations, newest first, optionally narrowed to one kind
   * (the kind of the topic they were generated in).
   */
  async queryWithBatch({
    limit,
    offset,
    type,
  }: {
    limit: number;
    offset: number;
    type?: GenerationKind;
  }): Promise<{ items: GenerationWithBatch[]; total: number }> {
    const where = type
      ? and(
          this.ownership(),
          exists(
            this.db
              .select({ id: generationBatches.id })
              .from(generationBatches)
              .innerJoin(
                generationTopics,
                eq(generationTopics.id, generationBatches.generationTopicId),
              )
              .where(
                and(
                  eq(generationBatches.id, generations.generationBatchId),
                  eq(generationTopics.type, type),
                ),
              ),
          ),
        )
      : this.ownership();

    const [items, [{ total }]] = await Promise.all([
      this.db.query.generations.findMany({
        limit,
        offset,
        orderBy: [desc(generations.createdAt), desc(generations.id)],
        where,
        with: { asyncTask: true, batch: BATCH_RELATION },
      }),
      this.db.select({ total: count() }).from(generations).where(where),
    ]);

    return { items: items as GenerationWithBatch[], total };
  }

  async findByAsyncTaskId(asyncTaskId: string) {
    log('Finding generation by asyncTaskId: %s', asyncTaskId);

    return this.db.query.generations.findFirst({
      where: and(eq(generations.asyncTaskId, asyncTaskId), this.ownership()),
    });
  }

  async delete(id: string, trx?: Transaction) {
    log('Deleting generation: %s for user: %s', id, this.userId);

    const executeDelete = async (tx: Transaction) => {
      return await tx
        .delete(generations)
        .where(and(eq(generations.id, id), this.ownership()))
        .returning();
    };

    const result = await (trx ? executeDelete(trx) : this.db.transaction(executeDelete));
    const deletedGeneration = result[0];

    log('Generation %s deleted successfully', id);
    return deletedGeneration;
  }

  /**
   * Find generation by ID and transform it to frontend type
   * This method uses findByIdWithAsyncTask and applies transformation
   */
  async findByIdAndTransform(id: string): Promise<Generation | null> {
    log('Finding and transforming generation: %s', id);

    const generation = await this.findByIdWithAsyncTask(id);
    if (!generation) {
      log('Generation %s not found', id);
      return null;
    }

    return await this.transformGeneration(generation);
  }

  /**
   * Transform a GenerationItem (database type) to Generation (frontend type)
   * This method processes asset URLs and async task information
   */
  async transformGeneration(generation: GenerationWithAsyncTask): Promise<Generation> {
    // Process asset URLs if they exist, following the same logic as in generationBatch.ts
    const asset = generation.asset as ImageGenerationAsset | VideoGenerationAsset | null;
    const musicAsset = asset?.type === 'audio' ? (asset as unknown as MusicGenerationAsset) : null;
    if (musicAsset?.url) {
      // Songs have no thumbnail: resolve the audio and the optional cover art
      const [url, coverUrl] = await Promise.all([
        this.fileService.getFileAccessUrl({
          fileId: generation.fileId ?? undefined,
          url: musicAsset.url,
        }),
        musicAsset.coverUrl ? this.fileService.getFullFileUrl(musicAsset.coverUrl) : undefined,
      ]);
      musicAsset.url = url;
      if (coverUrl) musicAsset.coverUrl = coverUrl;
    } else if (asset && asset.url && asset.thumbnailUrl) {
      const urlPromises: Promise<string>[] = [
        this.fileService.getFileAccessUrl({
          fileId: generation.fileId ?? undefined,
          url: asset.url,
        }),
        this.fileService.getFullFileUrl(asset.thumbnailUrl),
      ];

      // Also convert coverUrl for video assets
      const videoAsset = asset as VideoGenerationAsset;
      const hasCoverUrl = videoAsset.coverUrl;
      if (hasCoverUrl) {
        urlPromises.push(this.fileService.getFullFileUrl(videoAsset.coverUrl!));
      }

      const imageAsset = asset as ImageGenerationAsset;
      const [urls, layers] = await Promise.all([
        Promise.all(urlPromises),
        imageAsset.layers
          ? pMap(
              imageAsset.layers,
              async (layer) => ({
                ...layer,
                thumbnailUrl: await this.fileService.getFullFileUrl(layer.thumbnailUrl),
                url: await this.fileService.getFullFileUrl(layer.url),
              }),
              { concurrency: LAYER_URL_CONCURRENCY },
            )
          : undefined,
      ]);
      asset.url = urls[0];
      asset.thumbnailUrl = urls[1];
      if (hasCoverUrl) {
        videoAsset.coverUrl = urls[2];
      }
      if (layers) imageAsset.layers = layers;
    }

    const previousGenerationId = (
      generation.asyncTask?.metadata as VideoGenerationTaskMetadata | null | undefined
    )?.previousGenerationId;

    // Build the Generation object following the same structure as in generationBatch.ts
    const result: Generation = {
      asset,
      asyncTaskId: generation.asyncTaskId || null,
      createdAt: generation.createdAt,
      ...(generation.fileId ? { fileId: generation.fileId } : {}),
      id: generation.id,
      ...(previousGenerationId ? { previousGenerationId } : {}),
      seed: generation.seed,
      task: {
        error: generation.asyncTask?.error
          ? (generation.asyncTask.error as AsyncTaskError)
          : undefined,
        id: generation.asyncTaskId || '',
        status: (generation.asyncTask?.status as AsyncTaskStatus) || 'pending',
      },
    };
    return result;
  }
}
