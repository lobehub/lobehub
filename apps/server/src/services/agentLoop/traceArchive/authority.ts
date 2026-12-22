import { TRPCError } from '@trpc/server';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';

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

import { snapshotRevision } from '../traceDestination';
import { archiveRoot } from './codec';
import { prefixColumn, publicationHeads, type Summary } from './registry';

const id = z.string().trim().min(1).max(512);
const binding = z.strictObject({
  agentId: id.nullable(),
  sourceMessageId: id.nullable(),
  threadId: id.nullable(),
  topicId: id.nullable(),
  userId: id,
  workspaceId: id.nullable(),
});
const item = z.strictObject({
  binding: binding.optional(),
  id,
  key: z.string().min(1).max(1024).optional(),
  ref: z.string().min(1).max(2048).optional(),
  version: z.number().int().positive().optional(),
});
export const traceAccessInput = z.strictObject({
  actorId: id,
  deploymentId: id,
  items: z
    .array(item)
    .min(1)
    .max(32)
    .refine((items) => new Set(items.map((i) => i.id)).size === items.length),
  purpose: z.enum([
    'metadata',
    'status',
    'index',
    'step',
    'snapshot',
    'context-lint',
    'cache-break',
    'context-map',
  ]),
});
type Access = z.infer<typeof traceAccessInput>;

// Only the primary may authorize access. Reuse the product read policy (no
// visitor or Channel delegation) plus explicit tenant and active membership
// checks: DC is a service and has no user-session workspace middleware.
function candidates(db: LobeChatDatabase, ids: string[]) {
  return db
    .select({
      agentId: op.agentId,
      chatGroupId: op.chatGroupId,
      completedAt: op.completedAt,
      deployment: sql<string | null>`${op.metadata} #>> '{loop,deploymentId}'`,
      full: sql<boolean>`${op.metadata} #>> '{loop,tracePolicy}' = 'full'`,
      go: hasLoopState(),
      prefix: prefixColumn,
      id: op.id,
      key: op.traceS3Key,
      messageId: messages.id,
      sourceMessageId: sql<string | null>`${op.appContext}->>'sourceMessageId'`,
      threadId: op.threadId,
      topicId: op.topicId,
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
type Candidate = Awaited<ReturnType<typeof candidates>>[number] & { head?: Summary };

function matches(
  row: Candidate,
  requested: z.infer<typeof item>,
  { purpose, deploymentId }: Pick<Access, 'purpose' | 'deploymentId'>,
) {
  const { head, go } = row;
  const { binding: b, key, version, ref } = requested;
  if (go !== row.id.startsWith('op_go_')) return false;
  // Status conveys coverage counters, including disabled and expired archives.
  // It never grants access to a blob, an error or a trigger.
  if (purpose === 'status')
    return go && row.deployment === deploymentId && !!row.agentId && !!row.topicId;
  // Removed or reassigned messages must close the same path as a removed
  // topic. An archive can still contain the trigger even on a directory read.
  if (row.sourceMessageId !== row.messageId) return false;
  if (
    go &&
    (row.deployment !== deploymentId ||
      !row.full ||
      !row.agentId ||
      !row.topicId ||
      (head && (!(head.expiresAt > Date.now()) || head.state === 'expired')))
  )
    return false;
  if (purpose === 'metadata') {
    return (
      !!b &&
      b.userId === row.userId &&
      b.workspaceId === row.workspaceId &&
      b.topicId === row.topicId &&
      b.agentId === row.agentId &&
      b.threadId === row.threadId &&
      b.sourceMessageId === row.sourceMessageId &&
      (key === undefined || key === (go ? head?.exportKey : row.key))
    );
  }
  const directory = purpose === 'index' || purpose === 'step';
  if (!go) {
    return (
      !directory &&
      !ref &&
      !version &&
      !!key &&
      row.key === key &&
      key.startsWith('agent-traces/') &&
      !key.startsWith('agent-traces/v1/') &&
      (key.endsWith('/' + row.id + '.json.zst') || key.endsWith('/' + row.id + '.json'))
    );
  }
  if (!head || head.revision !== version || !ref || head.ref !== ref) return false;
  if (directory) return head.state === 'ready' || head.state === 'recording';
  const root = archiveRoot(JSON.stringify([row.workspaceId, row.userId]), row.id);
  return (
    !!row.completedAt &&
    head.state === 'ready' &&
    head.covered === head.received &&
    head.covered === head.expected &&
    key === head.exportKey &&
    snapshotRevision(root, key, version, head.state) !== undefined
  );
}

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

/**
 * The product console applies its own viewer/initiator policy first. Recheck
 * the recording owner's grant and the exact published snapshot as well, using
 * the same primary read as DC. Never infer authorization from a stored key.
 */
export async function currentGoSnapshots(
  db: LobeChatDatabase,
  ids: string[],
  deploymentId?: string,
) {
  const keys = new Map<string, string>();
  const distinct = [...new Set(ids.filter((id) => id.startsWith('op_go_')))];
  if (!deploymentId || !distinct.length) return keys;
  const ctx = { deploymentId, purpose: 'snapshot' } as const;
  for (let i = 0; i < distinct.length; i += 100) {
    const rows = await candidates(db, distinct.slice(i, i + 100));
    const allowed = [];
    const scopes = new Map<string, boolean>();
    for (const row of rows) {
      if (
        !row.go ||
        !row.full ||
        row.deployment !== deploymentId ||
        !row.topicId ||
        !row.agentId ||
        row.sourceMessageId !== row.messageId
      )
        continue;
      if (await scopeGranted(db, row, scopes)) allowed.push(row);
    }
    const heads = await publicationHeads(allowed, deploymentId);
    for (const row of allowed) {
      const head = heads.get(row.id);
      if (!head?.exportKey) continue;
      const request = { id: row.id, key: head.exportKey, ref: head.ref, version: head.revision };
      if (matches({ ...row, head }, request, ctx)) keys.set(row.id, head.exportKey);
    }
  }
  return keys;
}

export async function currentGoSnapshot(db: LobeChatDatabase, id: string, deploymentId?: string) {
  return (await currentGoSnapshots(db, [id], deploymentId)).get(id);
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

/** No bearer data, source content, object keys or reusable tickets leave the host.
 * Callers must repeat the same check after I/O. Memoize within this batch only. */
export async function authorizeTraceReads(db: LobeChatDatabase, input: Access) {
  const rows = await candidates(
    db,
    input.items.map(({ id }) => id),
  );
  const allowed: string[] = [];
  const grants = new Map<string, boolean>();
  const authorized: Candidate[] = [];
  for (const row of rows) {
    if (row.go && row.deployment !== input.deploymentId) continue;
    if (await scopeGranted(db, row, grants)) authorized.push(row);
  }
  // Status (including the lookup and feed preflight) never grants object
  // access. Blob and directory reads must match a live Go publication.
  const heads =
    input.purpose === 'status'
      ? new Map<string, Summary>()
      : await publicationHeads(
          authorized.filter((row) => row.go && row.full && row.sourceMessageId === row.messageId),
          input.deploymentId,
        );
  for (const entry of input.items) {
    const row = authorized.find((row) => row.id === entry.id);
    if (row && matches({ ...row, head: heads.get(entry.id) }, entry, input)) allowed.push(row.id);
  }
  console.info('loop.trace.authorize', {
    actorId: input.actorId,
    deploymentId: input.deploymentId,
    purpose: input.purpose,
    requested: input.items.map(({ id, version }) => ({ id, version })),
    allowed,
  });
  return { allowed };
}
