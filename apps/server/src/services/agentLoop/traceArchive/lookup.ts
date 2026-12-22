import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import { messageLinks } from '@/database/models/agentTurn/messageLinks';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasLoopState, readableOperationSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import { buildWorkspaceWhere } from '@/database/utils/workspace';

/** A dispatch or queue message identifier is never a conversation message ID. */
export function byMessage(
  ctx: { db: LobeChatDatabase; userId: string; workspaceId?: string | null },
  messageId: string,
  topicId?: string,
  cursor?: string,
) {
  const topics = ctx.db
    .select({ id: messages.topicId })
    .from(messages)
    .where(
      and(
        eq(messages.id, messageId),
        notTrashed(messages.isDeleted),
        buildWorkspaceWhere(
          { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
          messages,
        ),
      ),
    );
  const mapped = ctx.db
    .select({ turn: messageLinks.turnId })
    .from(messageLinks)
    .where(eq(messageLinks.messageId, messageId));
  const visible = and(
    buildWorkspaceWhere(
      { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
      agentOperations,
    ),
    readableOperationSource(),
    inArray(agentOperations.topicId, topics),
    topicId ? eq(agentOperations.topicId, topicId) : undefined,
    or(
      sql`${agentOperations.appContext}->>'sourceMessageId' = ${messageId}`,
      sql`${agentOperations.metadata}->'loop'->>'assistantMessageId' = ${messageId}`,
      inArray(agentOperations.id, mapped),
    ),
  );
  // Resolve the cursor inside the same authorization scope and snapshot.
  // PostgreSQL timestamps are more precise than a JavaScript Date.
  const anchor = ctx.db
    .select({ at: agentOperations.createdAt, id: agentOperations.id })
    .from(agentOperations)
    .where(and(visible, eq(agentOperations.id, cursor ?? '')));
  return ctx.db
    .select({
      agentId: agentOperations.agentId,
      causeId: sql<string | null>`${agentOperations.metadata}->'loop'->>'causeId'`,
      createdAt: agentOperations.createdAt,
      engine: sql<string>`case when ${hasLoopState()} then 'go-v1' else 'legacy' end`,
      operationId: agentOperations.id,
      parentOperationId: agentOperations.parentOperationId,
      sourceMessageId: sql<string | null>`${agentOperations.appContext}->>'sourceMessageId'`,
      status: agentOperations.status,
      topicId: agentOperations.topicId,
    })
    .from(agentOperations)
    .where(
      and(
        visible,
        cursor
          ? sql`(${agentOperations.createdAt},${agentOperations.id}) < (${anchor})`
          : undefined,
      ),
    )
    .orderBy(desc(agentOperations.createdAt), desc(agentOperations.id))
    .limit(101);
}
