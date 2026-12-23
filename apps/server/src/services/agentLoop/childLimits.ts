import {
  DEFAULT_SUB_AGENT_TIMEOUT_MS,
  MIN_SUB_AGENT_TIMEOUT_MS,
  SUB_AGENT_TIMEOUT_GRACE_MS,
} from '@lobechat/builtin-tool-lobe-agent';
import { LOADING_FLAT } from '@lobechat/const';
import { and, desc, eq, notInArray, sql } from 'drizzle-orm';

import { agentOperations, messages } from '@/database/schemas';

import { extractTextFromMessage } from '../agentRuntime/CompletionLifecycle/messageContent';
import type { StoredAction } from './actionState';
import type { LockedTurn } from './state';

/** How long the parent call stays open. A child stops working at its time
 * limit, and has the grace period to write down what it achieved. */
export function childTime(argumentsJson: string) {
  let timeout: unknown;
  try {
    timeout = JSON.parse(argumentsJson).timeout;
  } catch {
    // Admission rejects these arguments.
  }
  const limit =
    typeof timeout === 'number' && timeout >= MIN_SUB_AGENT_TIMEOUT_MS
      ? timeout
      : DEFAULT_SUB_AGENT_TIMEOUT_MS;
  return limit + SUB_AGENT_TIMEOUT_GRACE_MS;
}

export const childDeadline = (action: StoredAction) =>
  action.expiresAt!.getTime() - SUB_AGENT_TIMEOUT_GRACE_MS;

function duration(action: StoredAction) {
  const minutes = Math.max(
    1,
    Math.round((childDeadline(action) - action.dispatchedAt!.getTime()) / 60_000),
  );
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** The parent cannot tell an answer written at a limit from a finished task. */
export function limitNote(
  action: StoredAction,
  child: { answeredAt: Date; iterationNo: number; maxSteps: number | null },
) {
  const limit =
    child.maxSteps && child.iterationNo > child.maxSteps
      ? `step limit (${child.maxSteps} steps)`
      : child.answeredAt.getTime() >= childDeadline(action)
        ? `time limit (${duration(action)})`
        : undefined;
  if (!limit) return '';
  return `\n\nNote: the sub-agent stopped at its ${limit} before finishing, so the answer above may be incomplete.`;
}

/** What the parent reads about a child that did not even finish within the
 * grace period: that it was stopped, and the last thing it said. */
export async function timedOutChild({ db, row }: LockedTurn, action: StoredAction) {
  if (action.executor !== 'child' || !action.dispatchedAt || !action.expiresAt) return;
  if (action.deadline > new Date()) return;
  const [last] = await db
    .select({ content: messages.content, metadata: messages.metadata })
    .from(agentOperations)
    .innerJoin(
      messages,
      and(
        eq(messages.topicId, agentOperations.topicId),
        eq(messages.role, 'assistant'),
        sql`${messages.metadata}->>'operationId'=${agentOperations.id}`,
        notInArray(messages.content, ['', LOADING_FLAT]),
      ),
    )
    .where(
      and(
        eq(agentOperations.parentOperationId, row.id),
        eq(agentOperations.userId, row.userId),
        sql`${agentOperations.metadata}->'loop'->'child'->>'actionId'=${action.id}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  const lastReply = last && extractTextFromMessage(last);
  const head = `Sub-agent timed out after ${duration(action)} and was stopped before it finished. Anything it already did is kept in its thread.`;
  return lastReply ? `${head}\n\nIts last reply before the timeout:\n\n${lastReply}` : head;
}
