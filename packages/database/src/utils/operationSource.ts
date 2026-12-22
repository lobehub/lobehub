import { sql } from 'drizzle-orm';

import { agentOperations as op, agents, threads, topics, users } from '../schemas';
import { notTrashed } from './softDelete';
import { CHANNEL_TOPIC_TRIGGER } from './topicVisibility';

type Source = {
  userId: string;
  workspaceId?: string | null;
  agentId?: string | null;
  topicId?: string | null;
  threadId?: string | null;
};

/** Stored in app_context, outside the frequently updated progress and metadata.
 * Explicit nulls distinguish an unbound operation from a detached foreign key. */
export const sourceBinding = (row: Source) => [
  1,
  row.userId,
  row.workspaceId ?? null,
  row.agentId ?? null,
  row.topicId ?? null,
  row.threadId ?? null,
];

export function matchesSource(row: Source & { appContext: unknown }) {
  const context = row.appContext;
  if (!context || typeof context !== 'object' || !('sourceBinding' in context))
    return !!row.topicId;
  return JSON.stringify(context.sourceBinding) === JSON.stringify(sourceBinding(row));
}

/** Old rows with no evidence of their original topic remain available for
 * accounting only. Never treat an FK cleared by deletion as an authorization. */
export function attachedOperationSource() {
  return sql<boolean>`(case when coalesce(jsonb_exists(${op.appContext}, 'sourceBinding'),false)
    then ${op.appContext}->'sourceBinding' =
      jsonb_build_array(1,${op.userId},${op.workspaceId},${op.agentId},${op.topicId},${op.threadId})
    else ${op.topicId} is not null end
    and exists(select 1 from ${users} where ${users.id}=${op.userId}))`;
}

export function liveOperationSource() {
  return sql<boolean>`(${attachedOperationSource()}
    AND (${op.topicId} IS NULL OR EXISTS (
      SELECT 1 FROM ${topics}
      WHERE ${topics.id} = ${op.topicId} AND ${notTrashed(topics.isDeleted)}
    ))
    AND (${op.threadId} IS NULL OR EXISTS (
      SELECT 1 FROM ${threads}
      WHERE ${threads.id} = ${op.threadId} AND ${notTrashed(threads.isDeleted)}
    ))
    AND (${op.agentId} IS NULL OR EXISTS (
      SELECT 1 FROM ${agents}
      WHERE ${agents.id} = ${op.agentId} AND ${notTrashed(agents.isDeleted)}
    )))`;
}

// Keep extracted JSONB values out of IS [NOT] NULL predicates (pg_search).
// Explicit JSON null still counts as a present key, including a share marker.
export const hasLoopState = () =>
  sql<boolean>`coalesce(jsonb_exists(${op.metadata}, 'loop'), false)`;

// Both markers are authoritative for excluding operations from legacy writes.
// An idle reservation may not have a loop link yet. A retained or imported
// operation may still carry its link after losing its original identity.
export const legacyOperation = () =>
  sql<boolean>`(left(${op.id},6)<>'op_go_' and not ${hasLoopState()})`;

export const withoutLoopShare = () =>
  sql<boolean>`not coalesce(jsonb_exists(${op.metadata}->'loop', 'agentShare'), false)`;

export const loopAccessNotRevoked = () =>
  sql<boolean>`coalesce(${op.metadata}->'loop'->>'accessRevoked', '') <> 'true'`;

/** Creator-facing reads never inherit visitor or Channel execution identities. */
export function readableOperationSource() {
  return sql<boolean>`(${liveOperationSource()}
    AND ${loopAccessNotRevoked()}
    AND ${withoutLoopShare()}
    AND NOT EXISTS (
      SELECT 1 FROM ${topics} WHERE ${topics.id} = ${op.topicId}
        AND (${topics.senderId} IS NOT NULL OR ${topics.trigger} = ${CHANNEL_TOPIC_TRIGGER})
    ))`;
}
