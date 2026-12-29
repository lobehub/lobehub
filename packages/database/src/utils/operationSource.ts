import { GO_OPERATION_PATTERN } from '@lobechat/const/operationId';
import { and, sql, type SQLWrapper } from 'drizzle-orm';

import { agentOperations as op, agents, threads, topics, users } from '../schemas';
import { notShareVisitorTopicRef } from './shareVisitor';
import { notTrashed } from './softDelete';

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

// Written into the statement: the planner estimates it, whatever plan it keeps.
const goPattern = sql.raw(`'${GO_OPERATION_PATTERN}'`);

/** Whether the ID is one of the Go engine, as `isGoOperation` tells. No index
 * serves this, so a query needs another condition that narrows it down. */
export const goOperation = (id: SQLWrapper = op.id) => sql<boolean>`(${id} ~ ${goPattern})`;

/** Whether the Go engine named the operation after this digest, see `goOperationId`. */
export const endsWithGoDigest = (digest: string) => {
  const end = `_go_${digest}`;
  return sql<boolean>`right(${op.id}, ${sql.raw(String(end.length))}) = ${end}`;
};

// Both markers are authoritative for excluding operations from legacy writes.
// An idle reservation may not have a loop link yet. A retained or imported
// operation may still carry its link after losing its original identity.
export const legacyOperation = () =>
  sql<boolean>`(${op.id} !~ ${goPattern} and not ${hasLoopState()})`;

export const withoutLoopShare = () =>
  sql<boolean>`not coalesce(jsonb_exists(${op.metadata}->'loop', 'agentShare'), false)`;

/** What a creator can read of both engines: everything but the runs of share
 * visitors. The marker of the Go engine still tells once the topic is gone. */
export const readableOperationSource = () =>
  and(notShareVisitorTopicRef(op.topicId), withoutLoopShare());
