import { TRPCError } from '@trpc/server';
import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  agentOperations as op,
  agents,
  messages,
  threads,
  topics,
  workspaceMembers,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { hasLoopState, readableOperationSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import { assertCanViewTopicTargets } from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { readLatest } from './latest';
import { isRecorded, snapshotKey, traceRoot } from './operation';
import { loopTraceStores } from './storage';

// Only the primary may authorize access. Reuse the product read policy (no
// visitor or Channel delegation) plus explicit tenant and active membership
// checks: these callers have no user-session workspace middleware.
function candidates(db: LobeChatDatabase, ids: string[]) {
  return db
    .select({
      agentId: op.agentId,
      chatGroupId: op.chatGroupId,
      completedAt: op.completedAt,
      deployment: sql<string | null>`${op.metadata} #>> '{loop,deploymentId}'`,
      go: hasLoopState(),
      id: op.id,
      messageId: messages.id,
      metadata: sql<{ loop?: unknown } | null>`jsonb_build_object('loop',
        jsonb_build_object('tracePolicy', ${op.metadata} #> '{loop,tracePolicy}'))`,
      sourceMessageId: sql<string | null>`${op.appContext}->>'sourceMessageId'`,
      threadId: op.threadId,
      topicId: op.topicId,
      traceS3Key: op.traceS3Key,
      userId: op.userId,
      workspaceId: op.workspaceId,
    })
    .from(op)
    .leftJoin(agents, eq(agents.id, op.agentId))
    .leftJoin(topics, eq(topics.id, op.topicId))
    .leftJoin(threads, eq(threads.id, op.threadId))
    .leftJoin(
      messages,
      and(
        sql`${messages.id}=${op.appContext}->>'sourceMessageId'`,
        notTrashed(messages.isDeleted),
        eq(messages.userId, op.userId),
        sql`${messages.workspaceId} is not distinct from ${op.workspaceId}
       and ${messages.topicId} is not distinct from ${op.topicId}
       and ${messages.threadId} is not distinct from ${op.threadId}`,
      ),
    )
    .where(
      and(
        inArray(op.id, ids),
        readableOperationSource(),
        sql`(not ${hasLoopState()} or jsonb_exists(${op.appContext},'sourceBinding'))`,
        sql`not coalesce(jsonb_exists(${op.appContext}, 'channelBinding'),false)
   and (${op.workspaceId} is null or exists(
    select 1 from ${workspaceMembers} where ${workspaceMembers.workspaceId}=${op.workspaceId}
       and ${workspaceMembers.userId}=${op.userId} and ${workspaceMembers.deletedAt} is null))
   and (${op.agentId} is null or (${agents.workspaceId} is not distinct from ${op.workspaceId}
      and (${op.workspaceId} is not null or ${agents.userId}=${op.userId})))
   and (${op.topicId} is null or (${topics.workspaceId} is not distinct from ${op.workspaceId}
      and (${op.workspaceId} is not null or ${topics.userId}=${op.userId})))
   and (${op.threadId} is null or (${threads.workspaceId} is not distinct from ${op.workspaceId}
      and ${threads.topicId}=${op.topicId} and (${op.workspaceId} is not null or ${threads.userId}=${op.userId})))`,
      ),
    );
}
type Candidate = Awaited<ReturnType<typeof candidates>>[number];

/** Whether the operation is still what it was recorded for. */
const isAttached = (row: Candidate) =>
  row.go === row.id.startsWith('op_go_') &&
  // Removed or reassigned messages must close the same path as a removed
  // topic. A trace contains the message that started it.
  row.sourceMessageId === row.messageId;

const isRecordedBy = (row: Candidate, deploymentId: string) =>
  row.go && row.deployment === deploymentId && !!row.agentId && !!row.topicId && isRecorded(row);

async function granted(db: LobeChatDatabase, row: Candidate) {
  if (!row.workspaceId) return true;
  const ctx = { db, userId: row.userId, workspaceId: row.workspaceId };
  try {
    if (row.topicId) await assertCanViewTopicTargets(ctx, [row.topicId]);
    if (row.agentId)
      await assertCanUseWorkspaceAgent({ ...ctx, agentId: row.agentId, groupId: row.chatGroupId });
    return !!row.topicId || !!row.agentId;
  } catch (error) {
    if (
      error instanceof TRPCError &&
      ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code)
    )
      return false;
    throw error; // An outage must not consume an event as revoked.
  }
}

async function scopeGranted(db: LobeChatDatabase, row: Candidate, scopes: Map<string, boolean>) {
  const scope = JSON.stringify([
    row.workspaceId,
    row.userId,
    row.agentId,
    row.chatGroupId,
    row.topicId,
  ]);
  if (!scopes.has(scope)) scopes.set(scope, await granted(db, row));
  return scopes.get(scope);
}

/** The operations of the new engine a deployment may show to its own console. */
async function readableOperations(db: LobeChatDatabase, ids: string[], deploymentId: string) {
  const readable = new Map<string, Candidate>();
  const scopes = new Map<string, boolean>();
  for (let i = 0; i < ids.length; i += 100) {
    for (const row of await candidates(db, ids.slice(i, i + 100)))
      if (
        isAttached(row) &&
        isRecordedBy(row, deploymentId) &&
        (await scopeGranted(db, row, scopes))
      )
        readable.set(row.id, row);
  }
  return readable;
}

/**
 * Where the finished traces are. The product console applies its own policy for
 * the viewer first. This adds the grant of the user who was recorded. Go names a
 * trace shortly before it is there.
 */
export async function currentGoSnapshots(
  db: LobeChatDatabase,
  ids: string[],
  deploymentId?: string,
) {
  const keys = new Map<string, string>();
  const distinct = [...new Set(ids.filter((id) => id.startsWith('op_go_')))];
  if (!deploymentId || !distinct.length) return keys;
  for (const [id, row] of await readableOperations(db, distinct, deploymentId)) {
    const key = row.completedAt && snapshotKey(row);
    if (key) keys.set(id, key);
  }
  return keys;
}

/** Like {@link currentGoSnapshots}, but only once the trace is there. */
export async function currentGoSnapshot(
  db: LobeChatDatabase,
  id: string,
  deploymentId?: string,
  { recordings } = loopTraceStores(),
) {
  if (!deploymentId || !id.startsWith('op_go_')) return;
  const row = (await readableOperations(db, [id], deploymentId)).get(id);
  if (!row?.completedAt) return;
  const latest = recordings && (await readLatest(recordings, traceRoot(row)));
  if (latest && !latest.snapshot) return;
  return snapshotKey(row);
}
