import { LOADING_FLAT } from '@lobechat/const';
import { IN_FLIGHT_OPERATION_STATUS_LIST } from '@lobechat/types';
import {
  CLIENT_TIMEOUT,
  FALLBACK_TIMEOUT,
  LEGACY_PLACEHOLDER_TIMEOUT,
  topicRunRecoveryAt,
} from '@lobechat/utils/topicRunRecovery';
import { and, desc, eq, gt, inArray, notExists, or, sql } from 'drizzle-orm';

import { agentOperations, messages, topics } from '../../schemas';
import type { TopicModelContext } from './context';
import {
  ABANDONED_OPERATION_TTL_MS,
  isRunningOperationAlive,
  UNBOUNDED_OPERATION_STATUSES,
} from './runningOperation';
import { hasLiveTaskCallbackReservation } from './taskCallback';

/** A delayed heartbeat must neither revive a finished run nor extend its successor. */
export const heartbeatClientRun = async (ctx: TopicModelContext, id: string, runId: string) => {
  const [renewed] = await ctx.db
    .update(topics)
    .set({
      metadata: sql`jsonb_set(${topics.metadata}, '{clientRun,heartbeatAt}', to_jsonb(now()))`,
      updatedAt: sql`${topics.updatedAt}`,
    })
    .where(
      and(
        ctx.ownership(),
        eq(topics.id, id),
        eq(topics.status, 'running'),
        sql`${topics.metadata} -> 'clientRun' ->> 'id' = ${runId}`,
      ),
    )
    .returning({ id: topics.id });
  return !!renewed;
};

/**
 * A sidebar can suggest a topic, never the deadline or the outcome. Serialize
 * with new runs and heartbeats on the topic row and check activity again at
 * the write. Do not edit messages or restart a potentially side-effecting turn.
 */
export const recoverStaleRun = async (ctx: TopicModelContext, id: string) =>
  ctx.db.transaction(async (tx) => {
    const scope = and(eq(topics.id, id), ctx.mine(), ctx.notShareVisitor());
    const [row] = await tx
      .select({ metadata: topics.metadata, status: topics.status, updatedAt: topics.updatedAt })
      .from(topics)
      .where(scope)
      .for('update');
    if (!row) return null;

    const { metadata, status } = row;
    const marker = metadata?.runningOperation;
    if (hasLiveTaskCallbackReservation(metadata) || metadata?.scheduledRun) return null;
    if (status !== 'running') {
      // Another window already settled this topic. Repair only the local copy.
      return marker ? null : { recovered: false, status: status ?? 'active' };
    }

    const now = Date.now();
    const updatedAt = row.updatedAt.getTime();
    if (now < topicRunRecoveryAt(metadata, updatedAt)) return null;

    const childIds = marker?.childOperations?.map((child) => child.operationId);
    let timeout = FALLBACK_TIMEOUT;
    if (marker) {
      if (await isRunningOperationAlive(ctx, tx, marker)) return null;
      // A child can claim its slot before its operation row exists. Appending
      // a child updates the topic, so bound this protection by the same TTL.
      if (childIds?.length && now - updatedAt < ABANDONED_OPERATION_TTL_MS) {
        const recorded = await tx
          .select({ id: agentOperations.id })
          .from(agentOperations)
          .where(inArray(agentOperations.id, childIds));
        if (recorded.length < childIds.length) return null;
      }
    } else if (metadata?.clientRun) {
      timeout = CLIENT_TIMEOUT;
    } else if (now - updatedAt < FALLBACK_TIMEOUT) {
      // Old clients did not send heartbeats. Only shorten the fallback for
      // the specific abandoned assistant placeholder, never an arbitrary reply.
      const [last] = await tx
        .select({
          placeholder: sql<boolean>`${messages.role} = 'assistant' and ${messages.content} = ${LOADING_FLAT}
            and coalesce(${messages.metadata} ->> 'operationId', '') <> ''`,
        })
        .from(messages)
        .where(
          and(eq(messages.topicId, id), eq(messages.userId, ctx.userId), ctx.messageOwnership()),
        )
        // A user turn and its reply can share the transaction timestamp.
        // Random message ids do not encode their order.
        .orderBy(desc(messages.createdAt), sql`${messages.role} = 'user'`, desc(messages.id))
        .limit(1);
      if (!last?.placeholder) return null;
      timeout = LEGACY_PLACEHOLDER_TIMEOUT;
    }

    const operations = tx
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(
        and(
          or(
            eq(agentOperations.topicId, id),
            childIds?.length ? inArray(agentOperations.id, childIds) : undefined,
          ),
          inArray(agentOperations.status, [...IN_FLIGHT_OPERATION_STATUS_LIST]),
          // The reaper can miss historical rows. Parked approvals and tools have no deadline.
          or(
            inArray(agentOperations.status, [...UNBOUNDED_OPERATION_STATUSES]),
            gt(agentOperations.createdAt, new Date(now - ABANDONED_OPERATION_TTL_MS)),
            gt(agentOperations.updatedAt, new Date(now - ABANDONED_OPERATION_TTL_MS)),
          ),
        ),
      );
    const recentActivity = tx
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.topicId, id), gt(messages.updatedAt, new Date(now - timeout))));

    const { clientRun: _lease, ...rest } = metadata ?? {};
    const [recovered] = await tx
      .update(topics)
      .set({
        metadata: marker
          ? { ...rest, lastSettledOperationId: marker.operationId, runningOperation: null }
          : metadata?.clientRun
            ? rest
            : metadata,
        status: 'active',
        updatedAt: sql`${topics.updatedAt}`,
      })
      .where(
        and(scope, eq(topics.status, 'running'), notExists(operations), notExists(recentActivity)),
      )
      .returning({ id: topics.id });
    return recovered ? { recovered: true, status: 'active' as const } : null;
  });
