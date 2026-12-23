import debug from 'debug';
import type { Context } from 'hono';
import pMap from 'p-map';

import { GoalModel } from '@/database/models/goal';
import { getServerDB } from '@/database/server';
import { appEnv } from '@/envs/app';
import { qstashClient } from '@/libs/qstash';
import { advanceGoal } from '@/server/services/goal/advanceGoal';
import { GOAL_ADVANCE_PATH } from '@/server/services/goal/scheduler';
import { GoalSubscriptionService } from '@/server/services/goal/subscriptions';

let subscriptionAfter: string | undefined;

const log = debug('lobe-server:workflows:goal:sweep');

/**
 * How long a Work may hold its operation lease before the sweep treats the goal
 * as stalled. Above the coordinator's own claim TTL so a healthy run is never
 * swept while it is between heartbeats.
 */
const DEFAULT_STALE_AFTER_MS = 15 * 60 * 1000;

/**
 * Window, in seconds, over which one sweep's advances are spread. Published
 * without a delay they all landed within the same couple of seconds, several
 * per server, and their synchronous trajectory writes stacked into one long
 * event-loop stall. A stalled goal has already waited out the 15-minute stale
 * window, so two more minutes cost nothing.
 */
export const SWEEP_SPREAD_SECONDS = 120;

/** Concurrent QStash publishes while fanning out one sweep. */
const PUBLISH_CONCURRENCY = 10;

export interface GoalSweepPayload {
  /** Only report what would be advanced. */
  dryRun?: boolean;
  limit?: number;
  /** Override the stale window, in milliseconds. */
  staleAfterMs?: number;
}

/**
 * Cron-style safety net for goal advancement.
 *
 * The fast path is event-driven — creating a goal, resolving a gate, or a Work
 * Task settling all queue an advance. This sweep exists because that path can
 * be missed: a queue message can be dropped, a runner can die between
 * dispatching a Work and writing its outcome, and a Work can outlive its
 * operation lease with nobody left to reclaim it. Without it, one lost message
 * strands a long-horizon goal forever.
 *
 * Registered as a QStash Schedule pointing at this endpoint. Global scan, no
 * per-user auth; the route is signature-verified by `qstashAuth`.
 */
export async function sweep(c: Context) {
  try {
    const body = (await c.req.json().catch(() => ({}))) as GoalSweepPayload;
    const { dryRun = false, limit = 200, staleAfterMs = DEFAULT_STALE_AFTER_MS } = body ?? {};

    const db = await getServerDB();
    if (!dryRun)
      subscriptionAfter = await GoalSubscriptionService.reconcile(
        db,
        subscriptionAfter,
        Math.min(limit, 100),
      );
    const stalled = await GoalModel.listStalled(db, {
      limit,
      staleBefore: new Date(Date.now() - staleAfterMs),
    });

    log('scan: stalled=%d dryRun=%s', stalled.length, dryRun);

    if (dryRun || stalled.length === 0) {
      return c.json({ advanced: 0, dryRun, stalled: stalled.length, success: true });
    }

    const advanced = await fanout(
      stalled.map((goal) => ({
        goalId: goal.id,
        trigger: 'sweep' as const,
        userId: goal.userId,
        workspaceId: goal.workspaceId ?? undefined,
      })),
    );

    return c.json({ advanced, stalled: stalled.length, success: true });
  } catch (error) {
    console.error('[goal/sweep] Error:', error);
    return c.json({ error: error instanceof Error ? error.message : 'Internal error' }, 500);
  }
}

interface StalledGoal {
  goalId: string;
  trigger: 'sweep';
  userId: string;
  workspaceId?: string;
}

/**
 * Hand each goal off individually so one that throws cannot take the sweep
 * down with it, and so each gets its own retry budget in queue mode.
 */
const fanout = async (goals: StalledGoal[]): Promise<number> => {
  const results = appEnv.enableQueueAgentRuntime
    ? await publishAll(goals)
    : await Promise.allSettled(goals.map((goal) => advanceGoal(goal)));

  let advanced = 0;
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') advanced += 1;
    else
      console.error('[goal/sweep] advance failed goal=%s: %O', goals[index].goalId, result.reason);
  }
  return advanced;
};

const publishAll = async (goals: StalledGoal[]) => {
  if (!process.env.APP_URL) {
    throw new Error('APP_URL is required to fan out goal advances via QStash');
  }
  const url = `${process.env.APP_URL.replace(/\/$/, '')}${GOAL_ADVANCE_PATH}`;

  // Capped: the stalled list can hold up to `limit` goals, and each one is an
  // outbound publish. Settled per goal so one failed publish skips only it.
  return pMap(
    goals,
    (body): Promise<PromiseSettledResult<unknown>> =>
      qstashClient
        .publishJSON({ body, delay: Math.floor(Math.random() * SWEEP_SPREAD_SECONDS), url })
        .then(
          (value) => ({ status: 'fulfilled', value }),
          (reason) => ({ reason, status: 'rejected' }),
        ),
    { concurrency: PUBLISH_CONCURRENCY },
  );
};
