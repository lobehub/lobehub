import type { ImageGenerationTopic } from '@lobechat/types';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';

import { FileService } from '@/server/services/file';

import type { GenerationTopicItem } from '../schemas/generation';
import { generationBatches, generations, generationTopics } from '../schemas/generation';
import { users } from '../schemas/user';
import type { LobeChatDatabase } from '../type';
import type { DeletedGeneration, GenerationTopicType } from '../types/generation';
import { buildWorkspacePayload, buildWorkspaceWhere } from '../utils/workspace';

type GenerationTopicUpdate = Pick<Partial<ImageGenerationTopic>, 'coverUrl' | 'title'> & {
  visibility?: 'private' | 'public';
};

export class GenerationTopicModel {
  private userId: string;
  private db: LobeChatDatabase;
  private workspaceId?: string;
  private fileService: FileService;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.db = db;
    this.workspaceId = workspaceId;
    this.fileService = new FileService(db, userId);
  }

  private ownership = () =>
    buildWorkspaceWhere({ userId: this.userId, workspaceId: this.workspaceId }, generationTopics);

  queryAll = async (type?: GenerationTopicType) => {
    const conditions = [this.ownership()];
    if (type) {
      conditions.push(eq(generationTopics.type, type));
    }

    const rows = await this.db
      .select({
        avatar: users.avatar,
        fullName: users.fullName,
        topic: generationTopics,
        username: users.username,
      })
      .from(generationTopics)
      .leftJoin(users, eq(generationTopics.userId, users.id))
      .orderBy(desc(generationTopics.updatedAt))
      .where(and(...conditions));

    return Promise.all(
      rows.map(async ({ topic, avatar, fullName, username }) => {
        const coverUrl = topic.coverUrl
          ? await this.fileService.getFullFileUrl(topic.coverUrl)
          : topic.coverUrl;
        return {
          ...topic,
          coverUrl,
          creator: {
            avatar,
            fullName,
            id: topic.userId,
            username,
          },
        };
      }),
    );
  };

  findById = async (id: string): Promise<GenerationTopicItem | undefined> => {
    const [topic] = await this.db
      .select()
      .from(generationTopics)
      .where(and(eq(generationTopics.id, id), this.ownership()))
      .limit(1);

    return topic;
  };

  create = async (title: string, type?: GenerationTopicType, visibility?: 'private' | 'public') => {
    const [newGenerationTopic] = await this.db
      .insert(generationTopics)
      .values(
        buildWorkspacePayload(
          { userId: this.userId, workspaceId: this.workspaceId },
          {
            title,
            type: type ?? 'image',
            ...(this.workspaceId ? { visibility: visibility ?? 'private' } : {}),
          },
        ),
      )
      .returning();

    return newGenerationTopic;
  };

  update = async (
    id: string,
    data: GenerationTopicUpdate,
  ): Promise<GenerationTopicItem | undefined> => {
    return this.db.transaction(async (tx) => {
      const [updatedTopic] = await tx
        .update(generationTopics)
        .set({ ...data, updatedAt: new Date() })
        .where(and(eq(generationTopics.id, id), this.ownership()))
        .returning();

      if (updatedTopic && data.visibility) {
        await this.syncGenerationVisibility(tx, id, data.visibility);
      }
      return updatedTopic;
    });
  };

  /**
   * `generations.visibility` is a copy of the topic's, so per-space counts need no join. Every
   * write to the topic's visibility goes through here to keep the copy in step.
   */
  private syncGenerationVisibility = async (
    tx: Pick<LobeChatDatabase, 'update'>,
    topicId: string,
    visibility: 'private' | 'public',
  ) => {
    await tx
      .update(generations)
      .set({ visibility })
      .where(
        inArray(
          generations.generationBatchId,
          this.db
            .select({ id: generationBatches.id })
            .from(generationBatches)
            .where(eq(generationBatches.generationTopicId, topicId)),
        ),
      );
  };

  /**
   * Set the cover only when the topic has none yet. Generations in one batch
   * finish concurrently, so the `cover_url IS NULL` guard lets exactly one of
   * them win; callers clean up their uploaded cover when this returns undefined.
   */
  updateCoverIfEmpty = async (
    id: string,
    coverUrl: string,
  ): Promise<GenerationTopicItem | undefined> => {
    const [updatedTopic] = await this.db
      .update(generationTopics)
      .set({ coverUrl, updatedAt: new Date() })
      .where(and(eq(generationTopics.id, id), this.ownership(), isNull(generationTopics.coverUrl)))
      .returning();

    return updatedTopic;
  };

  /**
   * Replace the cover and return the cover it displaced. Reading and writing
   * under one row lock means concurrent replacements (or a server-set cover
   * landing meanwhile) each see the cover they actually overwrote, so callers
   * can delete exactly that object.
   */
  replaceCover = async (
    id: string,
    coverUrl: string,
  ): Promise<{ previousCoverUrl: string | null; topic: GenerationTopicItem } | undefined> =>
    this.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ coverUrl: generationTopics.coverUrl })
        .from(generationTopics)
        .where(and(eq(generationTopics.id, id), this.ownership()))
        .for('update');
      if (!current) return undefined;

      const [topic] = await tx
        .update(generationTopics)
        .set({ coverUrl, updatedAt: new Date() })
        .where(and(eq(generationTopics.id, id), this.ownership()))
        .returning();

      return { previousCoverUrl: current.coverUrl, topic };
    });

  /**
   * Flip a generation topic's `visibility`. Bidirectional publish/unpublish.
   * The combined `user_id = ?` + `visibility = fromVisibility` guards keep the
   * operation creator-only and idempotent against rows already at the target
   * visibility.
   *
   * Unpublishing is safe by design — after the flip, `buildWorkspaceWhere`
   * hides the topic (and its batches/generations) from other members on the
   * next read. Files that back the assets are protected separately at their
   * own `files.visibility`.
   */
  setVisibility = async (
    id: string,
    visibility: 'private' | 'public',
  ): Promise<GenerationTopicItem | undefined> => {
    const fromVisibility = visibility === 'public' ? 'private' : 'public';

    return this.db.transaction(async (tx) => {
      const [updatedTopic] = await tx
        .update(generationTopics)
        .set({ updatedAt: new Date(), visibility })
        .where(
          and(
            eq(generationTopics.id, id),
            this.ownership(),
            eq(generationTopics.userId, this.userId),
            eq(generationTopics.visibility, fromVisibility),
          ),
        )
        .returning();

      if (updatedTopic) await this.syncGenerationVisibility(tx, id, visibility);
      return updatedTopic;
    });
  };

  /**
   * Delete a generation topic; its batches and generations go with it through FK cascades.
   *
   * The generations' `files` rows are another aggregate, so releasing them is left to
   * `GenerationDeletionRepo`, which runs this delete and that release in one transaction.
   *
   * @param id - The topic ID to delete
   * @returns The deleted topic and the asset / file of every generation it took with it, or
   * undefined if the topic is not found or not accessible
   */
  delete = async (
    id: string,
  ): Promise<
    | {
        deletedTopic: GenerationTopicItem;
        generations: DeletedGeneration[];
      }
    | undefined
  > => {
    const topicWithBatches = await this.db.query.generationTopics.findFirst({
      where: and(eq(generationTopics.id, id), this.ownership()),
      with: {
        batches: {
          with: {
            generations: {
              columns: {
                asset: true,
                fileId: true,
              },
            },
          },
        },
      },
    });

    // If topic doesn't exist or doesn't belong to user, return undefined
    if (!topicWithBatches) {
      return undefined;
    }

    const [deletedTopic] = await this.db
      .delete(generationTopics)
      .where(and(eq(generationTopics.id, id), this.ownership()))
      .returning();

    if (!deletedTopic) return undefined;

    return {
      deletedTopic,
      generations: topicWithBatches.batches.flatMap((batch) => batch.generations),
    };
  };
}
