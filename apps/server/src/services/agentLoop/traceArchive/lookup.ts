import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { agentLoopHistory, agentOperations } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notShareVisitorTopicRef } from '@/database/utils/shareVisitor';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

/** A dispatch or queue message identifier is never a conversation message ID. */
export function byMessage(
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
  messageId: string,
  topicId?: string,
) {
  const mapped = ctx.db
    .select({ turn: agentLoopHistory.turnId })
    .from(agentLoopHistory)
    .where(eq(agentLoopHistory.messageId, messageId));
  return ctx.db
    .select({
      agentId: agentOperations.agentId,
      causeId: sql<string | null>`${agentOperations.metadata}->'loop'->>'causeId'`,
      createdAt: agentOperations.createdAt,
      engine: sql<string>`case when ${agentOperations.metadata}->'loop' is null then 'legacy' else 'go-v1' end`,
      operationId: agentOperations.id,
      parentOperationId: agentOperations.parentOperationId,
      sourceMessageId: sql<string | null>`${agentOperations.appContext}->>'sourceMessageId'`,
      status: agentOperations.status,
      topicId: agentOperations.topicId,
    })
    .from(agentOperations)
    .where(
      and(
        buildWorkspaceWhere(
          { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
          agentOperations,
        ),
        notShareVisitorTopicRef(agentOperations.topicId),
        topicId ? eq(agentOperations.topicId, topicId) : undefined,
        or(
          sql`${agentOperations.appContext}->>'sourceMessageId' = ${messageId}`,
          sql`${agentOperations.metadata}->'loop'->>'assistantMessageId' = ${messageId}`,
          inArray(agentOperations.id, mapped),
        ),
      ),
    )
    .orderBy(desc(agentOperations.createdAt))
    .limit(100);
}
