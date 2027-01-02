import type {
  GoalGraphSnapshot,
  GoalItem,
  GoalManagerState,
  GoalTickResult,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { GoalGraphModel } from '@/database/models/goalGraph';
import { GoalRepository } from '@/database/repositories/goal';
import { goals } from '@/database/schemas/goal';
import { goalSubscriptions } from '@/database/schemas/goalSubscription';
import type { LobeChatDatabase } from '@/database/type';

import { scheduleGoalAdvance } from './scheduler';
import { planningInterval } from './subscriptionPolicy';
import { GoalSubscriptionService } from './subscriptions';

export const goalWaitSchema = z.object({
  until: z.string().datetime(),
  event: z
    .object({ type: z.string().trim().min(1).max(255), key: z.string().trim().min(1).max(255) })
    .strict()
    .optional(),
});

export const goalWakeEventSchema = z
  .object({
    waitToken: z.string().min(1).max(255),
    eventId: z.string().trim().min(1).max(255),
    type: z.string().trim().min(1).max(255),
    key: z.string().trim().min(1).max(255),
    summary: z.string().max(2000).optional(),
    reference: z.string().max(2000).optional(),
  })
  .strict();

/** The Goal receipt owns waiting; queue messages only request another check. */
export class GoalWaitService {
  constructor(
    private readonly db: LobeChatDatabase,
    private readonly userId: string,
    private readonly workspaceId?: string,
  ) {}

  /** Queue delays are bounded; a longer wait re-arms once each armed check fires. */
  static arm = (until: string, now = Date.now()) => {
    const delay = Math.max(1, Math.min(86400, Math.ceil((Date.parse(until) - now) / 1000)));
    return { armedUntil: new Date(now + delay * 1000).toISOString(), delay };
  };

  // The sweep also recovers lost callbacks after the deadline.
  schedule = async (goalId: string, delay: number) => {
    const bounded = await this.db.transaction(async (tx) => {
      const db = tx as unknown as LobeChatDatabase;
      const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(goalId);
      if (!goal || !['planning', 'running'].includes(goal.status)) return delay;
      const subs = await db
        .select()
        .from(goalSubscriptions)
        .where(and(eq(goalSubscriptions.goalId, goalId), eq(goalSubscriptions.enabled, true)));
      const now = Date.now();
      const windows = subs.flatMap((sub) =>
        sub.wakeCondition.type === 'observation_window'
          ? [
              Math.max(
                1,
                Math.ceil(
                  ((sub.cursor.lastWakeAt ? Date.parse(sub.cursor.lastWakeAt) : now) +
                    Math.max(sub.wakeCondition.intervalMs, planningInterval(sub.wakeCondition)) -
                    now) /
                    1000,
                ),
              ),
            ]
          : [],
      );
      const nextDelay = Math.min(delay, ...windows);
      const state = goal.config?.managerState;
      if (state?.wait && !state.wait.wake) {
        await this.save(db, goalId, {
          ...state,
          wait: { ...state.wait, armedUntil: new Date(now + nextDelay * 1000).toISOString() },
        });
      }
      return nextDelay;
    });
    return scheduleGoalAdvance({
      goalId,
      userId: this.userId,
      workspaceId: this.workspaceId,
      trigger: 'wake',
      delay: bounded,
    });
  };

  private save = async (db: LobeChatDatabase, goalId: string, state: GoalManagerState) => {
    await db
      .update(goals)
      .set({
        config: sql`jsonb_set(COALESCE(${goals.config}, '{}'::jsonb), '{managerState}', ${JSON.stringify(state)}::jsonb)`,
        updatedAt: new Date(),
      })
      .where(eq(goals.id, goalId));
  };

  advance = async (graph: GoalGraphSnapshot): Promise<GoalTickResult | null> => {
    await GoalSubscriptionService.forGoal(this.db, graph.goal.id);
    // Re-read after the start-of-wait scan may have durably installed a wake.
    const currentGoal = await new GoalRepository(this.db, this.userId, this.workspaceId).findById(
      graph.goal.id,
    );
    const state = currentGoal?.config?.managerState;
    const wait = state?.wait;
    if (!state?.consumed || !wait) return null;
    if (wait.wake)
      return graph.goal.config?.managerState?.wait?.wake
        ? null
        : {
            goalId: graph.goal.id,
            outcome: 'advanced',
            message: 'Widget observation woke this wait',
          };
    if (Date.parse(wait.until) > Date.now()) {
      await this.rearm(graph.goal.id, state.token);
      return {
        goalId: graph.goal.id,
        outcome: 'waiting_external',
        message: `Waiting until ${wait.until}: ${state.submitted?.reason ?? ''}`,
      };
    }
    await this.db.transaction(async (db) => {
      const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(
        graph.goal.id,
      );
      const current = goal?.config?.managerState;
      if (
        !goal ||
        !['planning', 'running'].includes(goal.status) ||
        current?.token !== state.token ||
        !current.consumed ||
        !current.wait ||
        current.wait.wake
      )
        return;
      const freshGraph = await new GoalGraphModel(db, this.userId, this.workspaceId).getGraph(
        goal.id,
      );
      if (freshGraph?.decisions.some((decision) => decision.status === 'pending')) return;
      await this.save(db, goal.id, {
        ...current,
        wait: { ...current.wait, wake: { at: new Date().toISOString(), cause: 'timer' } },
      });
    });
    return {
      goalId: graph.goal.id,
      outcome: 'advanced',
      message: 'Wait elapsed; reconsider the Goal using current evidence',
    };
  };

  /**
   * Re-arm only when no scheduled check is still pending. Polling an unchanged
   * wait (e.g. `lh goal run` every few seconds) must not enqueue a wake per read.
   */
  private rearm = async (goalId: string, token: string) => {
    const delay = await this.db.transaction(async (db) => {
      const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(goalId);
      const current = goal?.config?.managerState;
      const wait = current?.wait;
      if (!goal || current?.token !== token || !wait || wait.wake) return;
      if (wait.armedUntil && Date.parse(wait.armedUntil) > Date.now()) return;
      const armed = GoalWaitService.arm(wait.until);
      await this.save(db, goalId, { ...current, wait: { ...wait, armedUntil: armed.armedUntil } });
      return armed.delay;
    });
    if (delay) await this.schedule(goalId, delay);
  };

  /**
   * End the current wait because its owner changed something. The caller holds
   * the Goal row lock. A wake that is already recorded starts the same turn.
   */
  wakeForOwner = async (db: LobeChatDatabase, goal: GoalItem, summary: string) => {
    const state = goal.config?.managerState;
    if (!state?.wait || !['planning', 'running'].includes(goal.status)) return false;
    if (state.wait.wake) return true;
    const graph = await new GoalGraphModel(db, this.userId, this.workspaceId).getGraph(goal.id);
    if (graph?.decisions.some((decision) => decision.status === 'pending')) return false;
    await this.save(db, goal.id, {
      ...state,
      wait: { ...state.wait, wake: { at: new Date().toISOString(), cause: 'owner', summary } },
    });
    return true;
  };

  /** First matching delivery wins; old turn tokens cannot wake subsequent waits. */
  deliver = async (goalId: string, input: z.infer<typeof goalWakeEventSchema>) => {
    const event = goalWakeEventSchema.parse(input);
    const result = await this.db.transaction(async (db) => {
      const goal = await new GoalRepository(db, this.userId, this.workspaceId).lockById(goalId);
      if (!goal) throw new TRPCError({ code: 'NOT_FOUND', message: 'Goal not found' });
      const state = goal.config?.managerState;
      const wait = state?.wait;
      if (
        !state ||
        state.token !== event.waitToken ||
        !wait?.event ||
        wait.event.type !== event.type ||
        wait.event.key !== event.key
      )
        return { accepted: false, reason: 'unmatched' as const };
      if (wait.wake) return { accepted: false, reason: 'already_woken' as const };
      // A pause is not undone by a producer. Redeliver after explicit resume,
      // or rely on the fallback timer. This receipt is not a historical inbox.
      if (!['planning', 'running'].includes(goal.status))
        return { accepted: false, reason: 'stopped' as const };
      const graph = await new GoalGraphModel(db, this.userId, this.workspaceId).getGraph(goalId);
      if (graph?.decisions.some((decision) => decision.status === 'pending'))
        return { accepted: false, reason: 'human_gate' as const };
      await this.save(db, goalId, {
        ...state,
        wait: {
          ...wait,
          wake: {
            at: new Date().toISOString(),
            cause: 'event',
            eventId: event.eventId,
            reference: event.reference,
            summary: event.summary,
          },
        },
      });
      return { accepted: true };
    });
    if (result.accepted)
      await scheduleGoalAdvance({
        goalId,
        userId: this.userId,
        workspaceId: this.workspaceId,
        trigger: 'wake',
      });
    return result;
  };
}
