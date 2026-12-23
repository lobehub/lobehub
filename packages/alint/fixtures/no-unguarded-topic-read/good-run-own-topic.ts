import { TopicModel } from '@/database/models/topic';
import type { LobeChatDatabase } from '@/database/type';

interface RunState {
  origin?: { topicId?: string; workspaceId?: string };
}

/**
 * Reads the run's own conversation. The run was authorized for this topic when
 * it started, so no further view check applies here.
 */
export const loadRunTopicTitle = async (
  db: LobeChatDatabase,
  userId: string,
  state: RunState,
): Promise<string | undefined> => {
  const topicId = state.origin?.topicId;
  if (!topicId) return undefined;

  const topic = await new TopicModel(db, userId, state.origin?.workspaceId).findById(topicId);
  return topic?.title ?? undefined;
};
