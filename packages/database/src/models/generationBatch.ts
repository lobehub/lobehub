import type { Generation, GenerationBatch, GenerationConfig } from '@lobechat/types';
import debug from 'debug';
import { and, desc, eq, exists } from 'drizzle-orm';

import { FileService } from '@/server/services/file';

import type {
  GenerationBatchItem,
  GenerationBatchWithGenerations,
  NewGenerationBatch,
} from '../schemas/generation';
import { generationBatches, generationTopics } from '../schemas/generation';
import type { LobeChatDatabase } from '../type';
import type { DeletedGeneration } from '../types/generation';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';
import { GenerationModel } from './generation';

const log = debug('lobe-image:generation-batch-model');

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

    // Transform the database result to match our frontend types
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

    log('Feed construction complete for topic: %s, returning %d batches', topicId, result.length);
    return result;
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
