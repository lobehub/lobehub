import { isGoOperation } from '@lobechat/const/operationId';
import type { LobeChatDatabase } from '@lobechat/database';
import { readChannelRun } from '@lobechat/types';
import { and, eq, isNull } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { agentOperations as operations, topics } from '@/database/schemas';
import { liveOperationSource, withoutTurnShare } from '@/database/utils/operationSource';
import { CHANNEL_TOPIC_TRIGGER } from '@/database/utils/topicVisibility';

/** The run that asks for credentials of its requester, never one of a share visitor.
 * A turn of the Go engine must also still have its live topic, and in a private
 * Channel its requester's own words. Device membership, the exact grant and the
 * approval policy are separate checks. */
export async function findCredentialRun(
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  operationId: string,
) {
  if (!isGoOperation(operationId))
    return new AgentOperationModel(db, userId, workspaceId).findOwnOperationById(operationId);
  const [row] = await db
    .select({
      operation: {
        agentId: operations.agentId,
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
        withoutTurnShare(),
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
