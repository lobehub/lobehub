import type { AgentOperationStatus, ChatTopicStatus } from '@lobechat/types';
import { and, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import {
  ABANDONED_OPERATION_TTL_MS,
  LIVE_OPERATION_STATUSES,
  UNBOUNDED_OPERATION_STATUSES,
} from '../models/topic/runningOperation';
import { agentOperations, topics } from '../schemas';
import type { LobeChatDatabase } from '../type';

/**
 * Start of the live run a server-set `runningOperation` marker names, on a
 * topic still persisted as `active` (or with no status) — null for any other
 * row, and for a marker whose run is over or aged out. Shared by
 * `topicRunStartedAtColumn` and the by-status sort rank, so a row ranks with
 * `running` exactly when the list reports it as running elsewhere.
 */
export const topicLiveMarkerRunStartedAt = (db: LobeChatDatabase) => {
  // No `IS [NOT] NULL` on the extracted value: with pg_search's bm25 index on
  // `topics` that shape crashes the planner (see `jsonbNullTest.test.ts`).
  const markerOperationId = sql`${topics.metadata} -> 'runningOperation' ->> 'operationId'`;
  // Primary-key lookup of the one operation the marker names, live by the
  // same rule as `isRunningOperationAlive`: a parked run (waiting on an async
  // tool or a human) still owns the topic and never ages out; the other live
  // statuses age out like an abandoned run.
  const markerStartedAt = db
    .select({ value: agentOperations.startedAt })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, markerOperationId),
        eq(agentOperations.topicId, topics.id),
        isNull(agentOperations.parentOperationId),
        isNotNull(agentOperations.startedAt),
        or(
          inArray(agentOperations.status, [
            ...UNBOUNDED_OPERATION_STATUSES,
          ] as AgentOperationStatus[]),
          and(
            inArray(agentOperations.status, [...LIVE_OPERATION_STATUSES] as AgentOperationStatus[]),
            gt(
              agentOperations.createdAt,
              sql`now() - make_interval(secs => ${ABANDONED_OPERATION_TTL_MS / 1000})`,
            ),
          ),
        ),
      ),
    )
    .limit(1);
  // No operation row at all behind the marker: `recordStart` can fail
  // non-fatally while the marker write still lands. Like
  // `isRunningOperationAlive`, trust the marker's own stamp while it is fresh.
  // The nested CASE checks the shape before casting — a malformed stamp must
  // not fail the whole list query.
  const markerStamp = sql`${topics.metadata} -> 'runningOperation' ->> 'startedAt'`;
  const markerStampAt = sql`CASE WHEN ${markerStamp} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN (${markerStamp})::timestamptz END`;
  const orphanMarkerStartedAt = sql`CASE
    WHEN NOT EXISTS (SELECT 1 FROM ${agentOperations} WHERE ${agentOperations.id} = ${markerOperationId})
      AND ${markerStampAt} > now() - make_interval(secs => ${ABANDONED_OPERATION_TTL_MS / 1000})
    THEN ${markerStampAt}
  END`;

  return sql<Date | null>`CASE
    WHEN COALESCE(${topics.status}, 'active') = 'active' AND COALESCE(${markerOperationId}, '') <> ''
    THEN COALESCE((${markerStartedAt}), ${orphanMarkerStartedAt})
  END`;
};

/**
 * The status the topic lists show for a topic: `running` while the server drives
 * a run on a topic still persisted as `active`, else the persisted status, with
 * a missing one read as `active`. SQL twin of `isTopicRunningOnServer` in
 * `@lobechat/utils`. The marker is compared, never tested for NULL, so the
 * expression is safe in a WHERE too.
 */
export const topicLiveStatus = (db: LobeChatDatabase) =>
  sql<ChatTopicStatus>`CASE
    WHEN (${topicLiveMarkerRunStartedAt(db)}) > '-infinity'::timestamptz THEN 'running'
    ELSE COALESCE(${topics.status}, 'active')
  END`;

/**
 * When the topic's current run started, so a list can show a live elapsed
 * clock instead of `updatedAt` (which moves on every message write). Every
 * topic list that renders running rows must select this — a row whose
 * persisted status is `running` but which lacks it shows a spinner with no
 * timer whenever the client holds no local operation for the topic.
 *
 * Resolution order for a topic persisted as `running`:
 * 1. The latest *top-level* running operation is the current run:
 *    sub-operations (callAgent) would restart the clock at their own spawn
 *    time, and an abandoned `running` row from a crashed earlier run sorts
 *    below the live one. Not scoped by `ownership()` — in a workspace the run
 *    may have been started by another member, and the topic join is already
 *    ownership-gated.
 * 2. Client-executed runs (desktop heterogeneous CLI, in-browser runtime)
 *    never reach `agent_operations`, so their start is stamped onto
 *    `metadata.runStartedAt` by the status write that claims the topic (see
 *    `TopicModel.update`). The operation row wins when both exist: it is the
 *    server's own record of the run, while the stamp is a client-reported time.
 *
 * A topic still persisted as `active` can be running too: the `running` status
 * is written by the client that starts or follows a run, so a run the server
 * starts on its own (`lh topic send`, an API call, a wake-up) only sets the
 * topic's `metadata.runningOperation` marker until some client opens it. For
 * those rows the column is the start of the operation the marker names, and
 * only while that operation is a live top-level run, parked runs included
 * (or, with no operation row at all, the marker's own fresh stamp); a marker a
 * killed process left behind ages out like it does for
 * `isRunningOperationAlive`.
 * Clients read a non-null value on an `active` row as "running elsewhere".
 *
 * CASE-gated so only rows that are actually running pay for the lookup — and
 * a stale running op (or stamp) under a finished topic can't resurrect a timer.
 */
export const topicRunStartedAtColumn = (db: LobeChatDatabase) => {
  const operationStartedAt = db
    .select({ value: agentOperations.startedAt })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.topicId, topics.id),
        eq(agentOperations.status, 'running'),
        isNull(agentOperations.parentOperationId),
        isNotNull(agentOperations.startedAt),
      ),
    )
    .orderBy(desc(agentOperations.startedAt))
    .limit(1);
  const stampedStartedAt = sql`(${topics.metadata} ->> 'runStartedAt')::timestamptz`;

  return sql<Date | null>`CASE
    WHEN ${topics.status} = 'running' THEN COALESCE((${operationStartedAt}), ${stampedStartedAt})
    ELSE ${topicLiveMarkerRunStartedAt(db)}
  END`
    .mapWith(agentOperations.startedAt)
    .as('run_started_at');
};
