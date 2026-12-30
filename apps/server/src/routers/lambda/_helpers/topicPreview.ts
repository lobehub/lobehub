import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';
import { TopicReferenceService } from '@/server/services/topicReference';

export const topicPreviewInput = z.object({
  aroundMessageId: z.string().optional(),
  highlightQuery: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(30).default(15),
  topicId: z.string(),
});

export type TopicPreviewInput = z.infer<typeof topicPreviewInput>;

/**
 * Lightweight, read-only preview of a topic's conversational messages.
 * Returns `null` when the topic does not exist or the caller may not view it
 * so transient search-preview hovers never surface noisy 404 errors.
 */
export const readTopicPreview = async (
  scope: { db: LobeChatDatabase; userId: string; workspaceId?: string },
  input: TopicPreviewInput,
) => {
  const topic = await new TopicReferenceService(
    scope.db,
    scope.userId,
    scope.workspaceId,
  ).findTopic(input.topicId);

  if (!topic) return null;

  const preview = await new MessageModel(
    scope.db,
    scope.userId,
    topic.workspaceId ?? undefined,
  ).queryTopicPreviewMessages({
    aroundMessageId: input.aroundMessageId,
    highlightQuery: input.highlightQuery,
    limit: input.limit,
    topicId: input.topicId,
  });

  return {
    ...preview,
    topic: {
      agentId: topic.agentId,
      groupId: topic.groupId,
      id: topic.id,
      title: topic.title,
      updatedAt: topic.updatedAt,
    },
  };
};
