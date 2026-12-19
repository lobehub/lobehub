import { ThreadStatus, ThreadType } from '@lobechat/types';
import { and, eq, isNull, sql } from 'drizzle-orm';

import { threads } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';

import type { childInvocation } from './childPolicy';
import { fenced, type LockedTurn, revoked, type Scope } from './state';

export function childThreadScope(scope: Scope, topicId: string, agentId: string) {
  return and(
    eq(threads.userId, scope.userId),
    eq(threads.topicId, topicId),
    eq(threads.agentId, agentId),
    eq(threads.type, ThreadType.Isolation),
    notTrashed(threads.isDeleted),
    scope.workspaceId ? eq(threads.workspaceId, scope.workspaceId) : isNull(threads.workspaceId),
  );
}

/** A child uses a fresh branch on the same topic, never taking the parent's
 * running-operation slot or creating a second sidebar conversation. */
export async function createChildThread(
  db: LobeChatDatabase,
  link: Awaited<ReturnType<typeof childInvocation>>,
  operationId: string,
  prior?: string | null,
) {
  const {
    parent: { row, state },
    args,
    topicId,
    target,
    callId,
  } = link;
  const now = new Date();
  const metadata = {
    operationId,
    sourceToolCallId: callId,
    loopParentTurn: row.id,
    startedAt: now.toISOString(),
  };
  if (prior) {
    if (!args.subAgentId) revoked();
    const [thread] = await db
      .select({ id: threads.id, status: threads.status, metadata: threads.metadata })
      .from(threads)
      .where(and(eq(threads.id, prior), childThreadScope(row, topicId, target)))
      .for('update');
    if (!thread || thread.status === ThreadStatus.Processing || !thread.metadata?.operationId)
      fenced();
    await db
      .update(threads)
      .set({
        lastActiveAt: now,
        status: ThreadStatus.Processing,
        metadata: {
          ...thread.metadata,
          completedAt: undefined,
          error: undefined,
          operationId,
          startedAt: metadata.startedAt,
        },
      })
      .where(eq(threads.id, prior));
    return prior;
  }
  if (args.subAgentId) revoked();
  const [thread] = await db
    .insert(threads)
    .values({
      agentId: target,
      userId: row.userId,
      workspaceId: row.workspaceId,
      topicId,
      groupId: row.chatGroupId,
      parentThreadId: row.threadId,
      type: ThreadType.Isolation,
      title: args.description ?? args.instruction.slice(0, 100),
      sourceMessageId: state.assistantMessageId,
      status: ThreadStatus.Processing,
      metadata,
    })
    .returning({ id: threads.id });
  return thread.id;
}

type Totals = {
  totalLlmCalls: number;
  totalToolCalls: number;
  totalTokens: number;
  totalCost: number;
};
export async function finishChildThread(
  turn: LockedTurn,
  status: string,
  now: Date,
  model: string | null | undefined,
  usage: Totals,
) {
  const { db, row } = turn;
  if (!row.threadId || !row.agentId || !row.topicId) return;
  const where = and(
    eq(threads.id, row.threadId),
    childThreadScope(row, row.topicId, row.agentId),
    sql`${threads.metadata}->>'operationId'=${row.id}`,
  );
  const [thread] = await db
    .select({ metadata: threads.metadata })
    .from(threads)
    .where(where)
    .for('update');
  if (!thread) return;
  const prev = thread.metadata;
  const totalLlmCalls = (prev?.totalLlmCalls ?? 0) + usage.totalLlmCalls;
  await db
    .update(threads)
    .set({
      status:
        status === 'done'
          ? ThreadStatus.Completed
          : status === 'interrupted'
            ? ThreadStatus.Cancel
            : ThreadStatus.Failed,
      lastActiveAt: now,
      metadata: {
        ...prev,
        model: model ?? undefined,
        completedAt: now.toISOString(),
        duration: Math.max(0, now.getTime() - (row.startedAt ?? row.createdAt).getTime()),
        totalSteps: totalLlmCalls,
        totalLlmCalls,
        totalCost: (prev?.totalCost ?? 0) + usage.totalCost,
        totalTokens: (prev?.totalTokens ?? 0) + usage.totalTokens,
        totalToolCalls: (prev?.totalToolCalls ?? 0) + usage.totalToolCalls,
      },
    })
    .where(where);
}
