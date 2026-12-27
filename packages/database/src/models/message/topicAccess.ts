import type { TopicVisibility } from '@lobechat/types';

import { topics } from '../../schemas';

/**
 * The access fields of a message's topic, read in the same query as the
 * message (`leftJoin(topics, …)`). A workspace caller's view filter decides the
 * topic's own visibility from them without reading the topic again. `null` when
 * the message has no topic.
 */
export interface MessageTopicAccess {
  userId: string;
  visibility: TopicVisibility | null;
  workspaceId: string | null;
}

/** Select these as `topic` next to the message columns. */
export const messageTopicAccessColumns = {
  userId: topics.userId,
  visibility: topics.visibility,
  workspaceId: topics.workspaceId,
};
