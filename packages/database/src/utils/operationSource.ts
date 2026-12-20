import { sql } from 'drizzle-orm';

import { agentOperations as op, agents, threads, topics } from '../schemas';
import { notTrashed } from './softDelete';
import { CHANNEL_TOPIC_TRIGGER } from './topicVisibility';

/**
 * Operations and billing survive their parents. A trashed source must become
 * unreadable immediately and recover on restore. After an FK cascade only
 * sourceDeletedAt distinguishes a purged run from a real topicless run.
 * Callers still have to enforce owner, workspace and resource permissions.
 */
export function liveOperationSource() {
  return sql`(${op.sourceDeletedAt} IS NULL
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
