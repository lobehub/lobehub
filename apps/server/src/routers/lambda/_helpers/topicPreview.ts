import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { MessageModel } from '@/database/models/message';
import { TopicModel } from '@/database/models/topic';
import { topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { CHANNEL_TOPIC_TRIGGER, readableChannelTopic } from '@/database/utils/topicVisibility';
import { TopicReferenceService } from '@/server/services/topicReference';

import { canViewTopic } from './conversationResourceGuard';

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
  let topic = await new TopicReferenceService(scope.db, scope.userId, scope.workspaceId).findTopic(
    input.topicId,
  );
  let includeShareVisitor = false;

  if (topic?.trigger === CHANNEL_TOPIC_TRIGGER) {
    // Channel run topics additionally require the viewer to satisfy
    // `readableChannelTopic` (requester, agent owner, and live in-scope channel).
    const [readable] = await scope.db
      .select({ id: topics.id })
      .from(topics)
      .where(
        and(
          eq(topics.id, topic.id),
          readableChannelTopic({ userId: scope.userId, workspaceId: topic.workspaceId }),
        ),
      )
      .limit(1);
    if (!readable) return null;
  } else if (!topic) {
    // Guest Channel runs carry `senderId`, so `findTopic` excludes them; admit
    // them only when `findReadableGuestRun` and `canViewTopic` both allow it.
    const guestRun = await new TopicModel(
      scope.db,
      scope.userId,
      scope.workspaceId,
    ).findReadableGuestRun(input.topicId);
    if (!guestRun || !(await canViewTopic(scope, guestRun))) return null;
    topic = guestRun;
    includeShareVisitor = true;
  }

  const preview = await new MessageModel(
    scope.db,
    scope.userId,
    topic.workspaceId ?? undefined,
    undefined,
    includeShareVisitor ? { includeShareVisitor: true } : undefined,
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
