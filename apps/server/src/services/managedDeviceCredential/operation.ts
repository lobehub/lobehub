import type { LobeChatDatabase } from '@lobechat/database';
import { readChannelRun } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';

import { agentOperations as operations, topics } from '@/database/schemas';
import {
  liveOperationSource,
  loopAccessNotRevoked,
  withoutLoopShare,
} from '@/database/utils/operationSource';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';

/** Credential issuance and redemption need the requester's private Channel
 * run, which is deliberately hidden from creator-facing operation lookups.
 * Check the runtime provenance and the live topic together on each exchange.
 * Device membership, the exact grant and approval policy are separate checks. */
export async function findCredentialRun(
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  operationId: string,
) {
  const [row] = await db
    .select({
      operation: {
        metadata: operations.metadata,
        parentOperationId: operations.parentOperationId,
        status: operations.status,
        topicId: operations.topicId,
        trigger: operations.trigger,
        userId: operations.userId,
        workspaceId: operations.workspaceId,
      },
      topic: {
        id: topics.id,
        metadata: topics.metadata,
        trigger: topics.trigger,
        userId: topics.userId,
        workspaceId: topics.workspaceId,
      },
    })
    .from(operations)
    .leftJoin(topics, eq(topics.id, operations.topicId))
    .where(
      and(
        eq(operations.id, operationId),
        eq(operations.userId, userId),
        eq(operations.status, 'running'),
        workspaceId ? eq(operations.workspaceId, workspaceId) : isNull(operations.workspaceId),
        liveOperationSource(),
        loopAccessNotRevoked(),
        withoutLoopShare(),
        isNull(topics.senderId),
      ),
    )
    .limit(1);
  if (!row) return;
  const { operation, topic } = row;
  if (operation.topicId && topic?.workspaceId !== operation.workspaceId) return;
  const channel =
    topic?.trigger === CHANNEL_TOPIC_TRIGGER || operation.trigger === CHANNEL_TOPIC_TRIGGER;
  if (
    channel &&
    (topic?.trigger !== CHANNEL_TOPIC_TRIGGER ||
      operation.trigger !== CHANNEL_TOPIC_TRIGGER ||
      operation.parentOperationId ||
      topic.userId !== userId ||
      topic.metadata?.bot ||
      topic.metadata?.botCreator ||
      !readChannelRun(operation.metadata)?.requesterAuthored)
  )
    return;
  return operation;
}
