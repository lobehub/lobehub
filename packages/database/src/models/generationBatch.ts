import type { Generation, GenerationBatch, GenerationConfig } from '@lobechat/types';
import debug from 'debug';
import { and, desc, eq, exists, sql } from 'drizzle-orm';

import { FileService } from '@/server/services/file';

import type {
  GenerationBatchItem,
  GenerationBatchWithGenerations,
  NewGenerationBatch,
} from '../schemas/generation';
import { generationBatches, generations, generationTopics } from '../schemas/generation';
import type { LobeChatDatabase } from '../type';
import type { DeletedGeneration, GenerationTopicType } from '../types/generation';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';
import { GenerationModel } from './generation';

const log = debug('lobe-image:generation-batch-model');

/** `created_at` cut to milliseconds, the precision a JS Date cursor can carry. */
const createdAtMs = (column: typeof generationBatches.createdAt) =>
  sql<Date>`date_trunc('milliseconds', ${column})`;

type GenerationBatchColumns = Pick<
  typeof generationBatches,
  'generationTopicId' | 'userId' | 'workspaceId'
>;

interface BatchUser {
  avatar: string | null;
  fullName: string | null;
  id: string;
  username: string | null;
}

export class GenerationBatchModel {
  private db: LobeChatDatabase;
  private userId: string;
  private workspaceId?: string;
  private fileService: FileService;
  private generationModel: GenerationModel;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.db = db;
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.fileService = new FileService(db, userId);
    this.generationModel = new GenerationModel(db, userId, workspaceId);
  }

  private ownership = (batchTable: GenerationBatchColumns = generationBatches) =>
    and(
      buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, batchTable),
      exists(
        this.db
          .select({ id: generationTopics.id })
          .from(generationTopics)
          .where(
            and(
              eq(generationTopics.id, batchTable.generationTopicId),
              buildWorkspaceWhere(
                { userId: this.userId, workspaceId: this.workspaceId },
                generationTopics,
              ),
            ),
          ),
      ),
    );

  async create(value: NewGenerationBatch): Promise<GenerationBatchItem> {
    log('Creating generation batch: %O', {
      topicId: value.generationTopicId,
      userId: this.userId,
    });

    const [topic] = await this.db
      .select({ id: generationTopics.id })
      .from(generationTopics)
      .where(
        and(
          eq(generationTopics.id, value.generationTopicId),
          buildWorkspaceWhere(
            { userId: this.userId, workspaceId: this.workspaceId },
            generationTopics,
          ),
        ),
      )
      .limit(1);

    if (!topic) {
      throw new Error('Generation topic not found');
    }

    const [result] = await this.db
      .insert(generationBatches)
      .values(
        buildWorkspacePayload({ userId: this.userId, workspaceId: this.workspaceId }, { ...value }),
      )
      .returning();

    log('Generation batch created successfully: %s', result.id);
    return result;
  }

  async findById(id: string): Promise<GenerationBatchItem | undefined> {
    log('Finding generation batch by ID: %s for user: %s', id, this.userId);

    const [result] = await this.db
      .select()
      .from(generationBatches)
      .where(and(eq(generationBatches.id, id), this.ownership()))
      .limit(1);

    log('Generation batch %s: %s', id, result ? 'found' : 'not found');
    return result;
  }

  async findByTopicId(topicId: string): Promise<GenerationBatchItem[]> {
    log('Finding generation batches by topic ID: %s for user: %s', topicId, this.userId);

    const results = await this.db
      .select()
      .from(generationBatches)
      .where(and(eq(generationBatches.generationTopicId, topicId), this.ownership()))
      .orderBy(desc(generationBatches.createdAt));

    log('Found %d generation batches for topic %s', results.length, topicId);
    return results;
  }

  /**
   * Find batches with their associated generations using relations
   */
  async findByTopicIdWithGenerations(topicId: string): Promise<GenerationBatchWithGenerations[]> {
    log(
      'Finding generation batches with generations for topic ID: %s for user: %s',
      topicId,
      this.userId,
    );

    const results = await this.db.query.generationBatches.findMany({
      orderBy: (table, { asc }) => [asc(table.createdAt)],
      where: (table, { and, eq }) =>
        and(eq(table.generationTopicId, topicId), this.ownership(table)),
      with: {
        generations: {
          orderBy: (table, { asc }) => [asc(table.createdAt), asc(table.id)],
          with: {
            asyncTask: true,
          },
        },
        user: {
          columns: {
            avatar: true,
            fullName: true,
            id: true,
            username: true,
          },
        },
      },
    });

    log('Found %d generation batches with generations for topic %s', results.length, topicId);
    return results as unknown as GenerationBatchWithGenerations[];
  }

  async queryGenerationBatchesByTopicIdWithGenerations(
    topicId: string,
  ): Promise<(GenerationBatch & { generations: Generation[] })[]> {
    log('Fetching generation batches for topic ID: %s for user: %s', topicId, this.userId);

    const batchesWithGenerations = await this.findByTopicIdWithGenerations(topicId);
    if (batchesWithGenerations.length === 0) {
      log('No batches found for topic: %s', topicId);
      return [];
    }

    const result = await this.transformBatches(batchesWithGenerations);

    log('Feed construction complete for topic: %s, returning %d batches', topicId, result.length);
    return result;
  }

  /** Turn batch rows (with generations and user) into the frontend feed shape. */
  private async transformBatches(
    batchesWithGenerations: GenerationBatchWithGenerations[],
  ): Promise<GenerationBatch[]> {
    const result: GenerationBatch[] = await Promise.all(
      batchesWithGenerations.map(async (batch) => {
        const [generations, config] = await Promise.all([
          // Transform generations
          Promise.all(
            batch.generations.map((gen) => this.generationModel.transformGeneration(gen)),
          ),
          // Transform config
          (async () => {
            const config = batch.config as GenerationConfig;

            // Handle single imageUrl
            if (config.imageUrl) {
              config.imageUrl = await this.fileService.getFullFileUrl(config.imageUrl);
            }

            // Handle endImageUrl (video start/end frame)
            if (config.endImageUrl) {
              config.endImageUrl = await this.fileService.getFullFileUrl(config.endImageUrl);
            }

            // Handle referenceAudioUrl (music cover reference track)
            if (config.referenceAudioUrl) {
              config.referenceAudioUrl = await this.fileService.getFullFileUrl(
                config.referenceAudioUrl,
              );
            }

            // Handle imageUrls array
            if (Array.isArray(config.imageUrls)) {
              config.imageUrls = await Promise.all(
                config.imageUrls.map((url) => this.fileService.getFullFileUrl(url)),
              );
            }
            return config;
          })(),
        ]);

        const batchUser = (batch as GenerationBatchWithGenerations & { user?: BatchUser }).user;
        return {
          config,
          createdAt: batch.createdAt,
          creator: {
            avatar: batchUser?.avatar ?? null,
            fullName: batchUser?.fullName ?? null,
            id: batch.userId,
            username: batchUser?.username ?? null,
          },
          generations,
          height: batch.height,
          id: batch.id,
          model: batch.model,
          prompt: batch.prompt,
          provider: batch.provider,
          width: batch.width,
        };
      }),
    );

    return result;
  }

  /**
   * One page of the most recent batches in this space, newest first, across all topics.
   * `cursor` is the last item of the previous page; `nextCursor` is null on the last page.
   */
  async queryRecentWithGenerations({
    cursor,
    limit,
    type,
  }: {
    cursor?: { createdAt: Date; id: string };
    limit: number;
    type?: GenerationTopicType;
  }): Promise<{
    items: (GenerationBatch & { generationTopicId: string })[];
    nextCursor: { createdAt: Date; id: string } | null;
  }> {
    log('Fetching recent generation batches (type: %s) for user: %s', type, this.userId);

    const cursorAt = cursor ? sql`${cursor.createdAt.toISOString()}::timestamptz` : undefined;

    const rows = (await this.db.query.generationBatches.findMany({
      limit: limit + 1,
      // The cursor travels as a JS Date (milliseconds) while the column has microseconds, so
      // order and compare on the millisecond-truncated value or rows near a page edge are lost.
      orderBy: (table, { desc }) => [desc(createdAtMs(table.createdAt)), desc(table.id)],
      where: (table, { and, eq, lt, or, exists }) =>
        and(
          this.ownership(table),
          type
            ? exists(
                this.db
                  .select({ id: generationTopics.id })
                  .from(generationTopics)
                  .where(
                    and(
                      eq(generationTopics.id, table.generationTopicId),
                      eq(generationTopics.type, type),
                    ),
                  ),
              )
            : undefined,
          cursorAt && cursor
            ? or(
                lt(createdAtMs(table.createdAt), cursorAt),
                and(eq(createdAtMs(table.createdAt), cursorAt), lt(table.id, cursor.id)),
              )
            : undefined,
        ),
      with: {
        generations: {
          orderBy: (table, { asc }) => [asc(table.createdAt), asc(table.id)],
          with: { asyncTask: true },
        },
        user: { columns: { avatar: true, fullName: true, id: true, username: true } },
      },
    })) as unknown as GenerationBatchWithGenerations[];

    const page = rows.slice(0, limit);
    const feed = await this.transformBatches(page);
    const items = feed.map((batch, i) => ({
      ...batch,
      generationTopicId: page[i].generationTopicId,
    }));
    const last = page.at(-1);
    return {
      items,
      nextCursor: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
    };
  }

  /**
   * How many results (generations) the space holds, per topic type: one `GROUP BY` on
   * `generations` (its `type` / `visibility` mirror the owning topic), served by the partial
   * `generations_{personal,workspace}_type_idx`.
   *
   * Same set `queryRecentWithGenerations` pages through: the space's rows, minus other members'
   * private topics, minus trashed rows. A topic or batch delete is a hard delete that cascades to
   * its generations, so those are gone from both. Rows with a NULL `type` (not backfilled yet)
   * are not counted.
   */
  async countGenerationsByType(): Promise<Record<GenerationTopicType, number>> {
    const rows = await this.db
      .select({ count: sql<number>`count(*)::int`, type: generations.type })
      .from(generations)
      .where(
        buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, generations),
      )
      .groupBy(generations.type);

    const counts: Record<GenerationTopicType, number> = { image: 0, music: 0, video: 0 };
    for (const row of rows) {
      if (row.type && row.type in counts) counts[row.type] = row.count;
    }
    return counts;
  }

  /**
   * Delete a generation batch; its generations go with it through the FK cascade.
   *
   * The generations' `files` rows are another aggregate, so releasing them is left to
   * `GenerationDeletionRepo`, which runs this delete and that release in one transaction.
   *
   * @param id - The batch ID to delete
   * @returns The deleted batch and the asset / file of each generation it took with it, or
   * undefined if the batch is not found or not accessible
   */
  async delete(id: string): Promise<
    | {
        deletedBatch: GenerationBatchItem;
        generations: DeletedGeneration[];
      }
    | undefined
  > {
    log('Deleting generation batch: %s for user: %s', id, this.userId);

    const batchWithGenerations = await this.db.query.generationBatches.findFirst({
      where: (table, { and, eq }) => and(eq(table.id, id), this.ownership(table)),
      with: {
        generations: {
          columns: {
            asset: true,
            fileId: true,
          },
        },
      },
    });

    // If batch doesn't exist or doesn't belong to user, return undefined
    if (!batchWithGenerations) {
      return undefined;
    }

    const [deletedBatch] = await this.db
      .delete(generationBatches)
      .where(and(eq(generationBatches.id, id), this.ownership()))
      .returning();

    if (!deletedBatch) return undefined;

    log('Generation batch %s deleted successfully', id);

    return { deletedBatch, generations: batchWithGenerations.generations };
  }
}
