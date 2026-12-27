import { and, eq, type SQL, sql } from 'drizzle-orm';

import { agentOperations } from '../schemas/agentOperations';
import type { LobeChatDatabase } from '../type';

/** How many redrives {@link claimStaleRedrive} keeps on the row for diagnosis. */
const STALE_REDRIVE_HISTORY_LIMIT = 10;

/**
 * Atomically claim the next redrive attempt for an operation whose liveness
 * lease has expired, so a stale step can be re-queued instead of stranding.
 *
 * The claim is the concurrency control for the whole reaper: the same
 * predicate that selects a candidate also consumes it, so two overlapping
 * sweeps (or two instances of one sweep) can never both re-queue the same
 * step. Three guards ride in the WHERE clause rather than in the caller:
 * - `status = 'running'` — a terminal op is nobody's business anymore.
 * - `updatedAt < staleBefore` — a heartbeat that landed between the SELECT
 *   and this UPDATE means the step is alive after all, and wins the race.
 * - attempt budget — a step that dies deterministically (poison payload,
 *   OOM) must stop costing LLM calls; when this predicate fails the caller
 *   falls back to abandoning the op with a user-visible error.
 *
 * The budget is spent per step (`stepIndex`): a run that moved on since its
 * last redrive did recover, so an unrelated death an hour later starts over
 * instead of being abandoned for the earlier ones.
 *
 * Each claim is also kept in `staleRedrive.history` (the newest
 * {@link STALE_REDRIVE_HISTORY_LIMIT}): when, at which step, and since when
 * the lease was silent. The claim overwrites `updatedAt`, so nothing else on
 * the row can tell a run that stalled once from one that stalled three times.
 *
 * Writing `metadata` also bumps `updatedAt` via `$onUpdate`, which re-arms
 * the lease: the redriven step gets a fresh stall window before the next
 * sweep can look at it again, and no extra bookkeeping is needed to keep
 * ticks from piling redrives onto an operation that is busy recovering.
 *
 * @returns the 1-based attempt number just claimed, or `null` when this
 *   operation is not (or no longer) eligible.
 */
export async function claimStaleRedrive(
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  {
    maxAttempts,
    operationId,
    staleBefore,
    stepIndex,
  }: {
    maxAttempts: number;
    operationId: string;
    staleBefore: Date;
    /** Index of the step to re-queue. Without it every attempt of the run counts. */
    stepIndex?: number;
  },
): Promise<number | null> {
  // `jsonb_build_object` and the bare comparison below both take `any`, so
  // every parameter feeding them needs an explicit cast — Postgres cannot
  // infer a placeholder's type from an `any` argument (42P18).
  const step = stepIndex ?? null;
  const spent = sql`coalesce((${agentOperations.metadata} #>> '{staleRedrive,attempts}')::int, 0)`;
  // A mark without a step (or a caller that names none) compares to null and keeps counting.
  const attempts = sql`(case when (${agentOperations.metadata} #>> '{staleRedrive,stepIndex}')::int <> ${step}::int then 0 else ${spent} end)`;
  const now = new Date().toISOString();
  const leaseAt = sql`to_char(${agentOperations.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
  const entry = sql`jsonb_build_object('at', ${now}::text, 'attempt', ${attempts} + 1, 'leaseAt', ${leaseAt}, 'stepIndex', ${step}::int)`;
  const history = sql`jsonb_path_query_array(coalesce(${agentOperations.metadata} #> '{staleRedrive,history}', '[]'::jsonb) || jsonb_build_array(${entry}), ${`$[last - ${STALE_REDRIVE_HISTORY_LIMIT - 1} to last]`}::jsonpath)`;

  const [row] = await db
    .update(agentOperations)
    .set({
      metadata: sql`coalesce(${agentOperations.metadata}, '{}'::jsonb) || jsonb_build_object('staleRedrive', jsonb_build_object('attempts', ${attempts} + 1, 'history', ${history}, 'lastAttemptAt', ${now}::text, 'stepIndex', ${step}::int))`,
    })
    .where(
      and(
        eq(agentOperations.id, operationId),
        eq(agentOperations.status, 'running'),
        sql`${agentOperations.updatedAt} < ${staleBefore}`,
        sql`${attempts} < ${maxAttempts}::int`,
        ownership,
      ),
    )
    .returning({ metadata: agentOperations.metadata });

  if (!row) return null;

  const claimed = (row.metadata as { staleRedrive?: { attempts?: number } } | null)?.staleRedrive
    ?.attempts;

  return typeof claimed === 'number' ? claimed : null;
}

/**
 * Give back an attempt claimed by {@link claimStaleRedrive} when the redrive
 * it was claimed for never actually went out.
 *
 * The budget exists to bound LLM spend on a step that dies deterministically,
 * so a delivery that failed to publish must not consume it — otherwise a
 * brief queue outage walks an otherwise healthy operation to its attempt
 * limit and retires it without a single recovery ever having been attempted.
 *
 * The claimed attempt number is checked in SQL so this can only ever undo
 * *its own* increment: a concurrent sweep that claimed the next attempt in
 * between moves the counter past `attempt` and this becomes a no-op.
 * `updatedAt` is deliberately left where the claim moved it, so the release
 * shortens no stall window — the next sweep still waits out a full lease.
 */
export async function releaseStaleRedrive(
  db: LobeChatDatabase,
  ownership: SQL | undefined,
  { attempt, operationId }: { attempt: number; operationId: string },
): Promise<boolean> {
  const [row] = await db
    .update(agentOperations)
    .set({
      metadata: sql`jsonb_set(coalesce(${agentOperations.metadata}, '{}'::jsonb) #- '{staleRedrive,history,-1}', '{staleRedrive,attempts}', to_jsonb(${attempt - 1}::int))`,
    })
    .where(
      and(
        eq(agentOperations.id, operationId),
        sql`(${agentOperations.metadata} #>> '{staleRedrive,attempts}')::int = ${attempt}::int`,
        ownership,
      ),
    )
    .returning({ id: agentOperations.id });

  return Boolean(row);
}
