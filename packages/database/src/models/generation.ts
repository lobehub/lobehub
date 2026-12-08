import type {
  AsyncTaskError,
  AsyncTaskStatus,
  Generation,
  GenerationAsset,
  ImageGenerationAsset,
  MusicGenerationAsset,
  VideoGenerationAsset,
  VideoGenerationTaskMetadata,
} from '@lobechat/types';
import { FileSource } from '@lobechat/types';
import debug from 'debug';
import { and, count, desc, eq, exists, inArray, isNull } from 'drizzle-orm';

import { FileService } from '@/server/services/file';

import type { NewFile } from '../schemas';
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
            this.db
              .select({ id: generationBatches.id })
              .from(generationBatches)
              .where(eq(generationBatches.generationTopicId, topicId)),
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
  ): Promise<{ file: { id: string } } | undefined> {
    log('Creating generation asset and file with transaction: %s', id);

    return await this.db.transaction(async (tx: Transaction) => {
      const topicVisibility = await this.findTopicVisibilityByGenerationId(id, tx);
      if (!topicVisibility) return;

      // Create file first using transaction
      // Since duplicates are very rare, we always create globalFile - checking existence first would be wasteful
      const newFile = await this.fileModel.create(
        {
          ...file,
          parentId: file.parentId ?? undefined,
          source,
          ...(this.workspaceId ? { visibility: topicVisibility } : {}),
        },
        true,
        tx,
      );

      // Update generation with asset and fileId using the transaction-aware update method
      await this.update(
        id,
        {
          // The column type predates music; the stored JSON shape is self-describing via `type`
          asset: asset as GenerationAsset,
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

      const urls = await Promise.all(urlPromises);
      asset.url = urls[0];
      asset.thumbnailUrl = urls[1];
      if (hasCoverUrl) {
        videoAsset.coverUrl = urls[2];
      }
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
