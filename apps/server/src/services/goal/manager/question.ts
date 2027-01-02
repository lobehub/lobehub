import { GOAL_COORDINATOR_ACTOR_ID } from '@lobechat/const/goal';
import type { GoalGraphSnapshot, GoalItem } from '@lobechat/types';

import { GoalGraphModel } from '@/database/models/goalGraph';
import { GoalRepository } from '@/database/repositories/goal';
import type { LobeChatDatabase } from '@/database/type';

import { goalGraph, type ManagerContext, saveManagerState } from './turnState';

/**
 * Withdraw the main Agent's own unanswered question and return the Goal to
 * planning with `reason`. The caller holds the Goal row lock.
 *
 * Only a question the main Agent asked is withdrawn. A coordinator gate (retry a
 * failed Task, release a batch) still needs its answer. Returns false when there
 * is no such question, or an answer got there first.
 */
export const withdrawQuestion = async (
  ctx: ManagerContext,
  db: LobeChatDatabase,
  goal: GoalItem,
  reason: (question: string) => string,
): Promise<boolean> => {
  const state = goal.config?.managerState;
  if (
    !state?.question ||
    goal.archivedAt ||
    !['planning', 'review', 'running'].includes(goal.status)
  )
    return false;
  const coordinator = new GoalGraphModel(db, ctx.userId, ctx.workspaceId, {
    id: GOAL_COORDINATOR_ACTOR_ID,
    type: 'system',
  });
  const decision = await coordinator.cancelDecision(
    goal.id,
    state.question.decisionId,
    'Question withdrawn before it was answered',
  );
  if (!decision) return false;
  const text = reason(decision.question);
  await saveManagerState(db, goal.id, { ...state, question: undefined, replanReason: text });
  const graph = await goalGraph(ctx, db).getGraph(goal.id);
  if (goal.status === 'review' && !graph?.decisions.some((d) => d.status === 'pending')) {
    await new GoalRepository(db, ctx.userId, ctx.workspaceId).updateStatus(goal.id, 'running');
    await coordinator.recordGoalStatus(goal.id, 'review', 'running', text);
  }
  return true;
};

/** Withdraw the open question once its expiry passes, so planning goes on without an answer. */
export const expireQuestion = async (
  ctx: ManagerContext,
  graph: GoalGraphSnapshot,
): Promise<boolean> => {
  const expired = (goal?: GoalItem) => {
    const expiresAt = goal?.config?.managerState?.question?.expiresAt;
    return !!expiresAt && Date.parse(expiresAt) <= Date.now();
  };
  // Every tick passes here; only a question that is due takes the lock.
  const open = graph.goal.config?.managerState?.question;
  if (
    !expired(graph.goal) ||
    !graph.decisions.some((d) => d.id === open!.decisionId && d.status === 'pending')
  )
    return false;
  return ctx.db.transaction(async (db) => {
    const goal = await new GoalRepository(db, ctx.userId, ctx.workspaceId).lockById(graph.goal.id);
    if (!goal || !expired(goal)) return false;
    return withdrawQuestion(
      ctx,
      db,
      goal,
      (question) => `The question "${question}" expired without an answer`,
    );
  });
};
