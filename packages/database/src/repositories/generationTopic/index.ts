import { GenerationModel } from '../../models/generation';
import { GenerationTopicModel } from '../../models/generationTopic';
import type { GenerationTopicItem } from '../../schemas/generation';
import type { LobeChatDatabase } from '../../type';

/**
 * Topic changes that also touch the topic's generations.
 *
 * `generations.visibility` mirrors the topic's, so per-space counts need no join. The topic and
 * its generations are separate aggregates; the unit of work lives here, each model writing only
 * its own rows inside one transaction.
 */
export class GenerationTopicRepo {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Flip a topic's visibility (creator only) and carry it to the topic's generations. */
  setVisibility = async (
    id: string,
    visibility: 'private' | 'public',
  ): Promise<GenerationTopicItem | undefined> =>
    this.db.transaction(async (trx) => {
      const db = trx as unknown as LobeChatDatabase;
      const topic = await new GenerationTopicModel(db, this.userId, this.workspaceId).setVisibility(
        id,
        visibility,
      );
      if (!topic) return;

      await new GenerationModel(db, this.userId, this.workspaceId).syncVisibilityByTopic(
        id,
        visibility,
      );
      return topic;
    });
}
