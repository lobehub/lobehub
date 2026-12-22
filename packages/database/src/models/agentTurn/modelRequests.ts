import type { LoopAttemptTiming, ModelUsage } from '@lobechat/types';
import { and, eq, sql, type SQLWrapper } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { agentOperations as op } from '../../schemas/agentOperations';
import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import {
  byTask,
  field,
  integerField,
  jsonField,
  taskData,
  taskId,
  type TaskOwner,
  taskScope,
  taskTypes,
  timeField,
} from './tasks';

type Disposition = 'not_sent' | 'rejected' | 'sent' | 'unknown';
type ModelRequest = {
  turnId: string;
  attemptId: string;
  requestKey: string;
  epoch: number;
  iterationNo: number;
  model: string;
  provider: string;
  digest: string;
  createdAt?: Date;
  status: 'dispatched' | 'completed' | 'failed' | 'unknown';
  upstreamId?: string;
  disposition?: Disposition;
  usage?: ModelUsage;
  timing?: LoopAttemptTiming;
};

/** An inference can fail before an assistant message exists. Keep one real
 * async request per attempt, independent of diagnostic capture. Only identities,
 * numbers and provider disposition belong here, never prompt or response text. */
export const modelRequests = new QueryBuilder()
  .select({
    id: tasks.id,
    turnId: sql<string>`${tasks.inferenceId}`.as('request_turn'),
    status: sql<ModelRequest['status']>`${tasks.status}`.as('request_status'),
    createdAt: tasks.createdAt,
    completedAt: timeField('completedAt'),
    attemptId: field<string>('attemptId'),
    requestKey: field<string>('requestKey'),
    epoch: integerField('epoch'),
    iterationNo: integerField('iterationNo'),
    model: field<string>('model'),
    provider: field<string>('provider'),
    digest: field<string>('digest'),
    disposition: field<Disposition | null>('disposition'),
    timing: jsonField<LoopAttemptTiming | null>('timing'),
    usage: jsonField<ModelUsage | null>('usage'),
    upstreamId: field<string | null>('upstreamId'),
  })
  .from(tasks)
  .where(eq(tasks.type, taskTypes.model))
  .as('model_requests');

const attemptTask = (turnId: string, attemptId: string) => taskId('model', turnId, attemptId);
export function requestTask(owner: TaskOwner, input: ModelRequest) {
  const { turnId, status, createdAt, ...metadata } = input;
  return {
    ...taskScope(owner),
    id: attemptTask(turnId, input.attemptId),
    type: taskTypes.model,
    inferenceId: turnId,
    parentId: taskId('dispatch', turnId, input.requestKey),
    status,
    metadata,
    createdAt,
  };
}

/** Caller holds the operation row lock. PK detects duplicate attempts, the
 * indexed parent key fences a second attempt reusing the same request key. */
export async function hasDispatch(db: LobeChatDatabase, turnId: string, requestKey: string) {
  const [prior] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(
      and(
        eq(tasks.type, taskTypes.model),
        eq(tasks.parentId, taskId('dispatch', turnId, requestKey)),
      ),
    )
    .limit(1);
  return !!prior;
}

export async function completeRequest(
  db: LobeChatDatabase,
  keys: { turnId: string; attemptId: string; epoch: bigint },
  result: Pick<ModelRequest, 'status' | 'disposition' | 'timing' | 'usage' | 'upstreamId'>,
) {
  const { status, ...receipt } = result;
  const completedAt = new Date();
  const accepted = db.$with('completed_request').as(
    db
      .update(tasks)
      .set({
        status,
        updatedAt: completedAt,
        metadata: sql`${taskData} || ${JSON.stringify({ ...receipt, completedAt })}::jsonb`,
      })
      .where(
        and(
          byTask(taskTypes.model, attemptTask(keys.turnId, keys.attemptId)),
          eq(tasks.inferenceId, keys.turnId),
          eq(tasks.status, 'dispatched'),
          sql`${taskData}->>'epoch'=${String(keys.epoch)}`,
        ),
      )
      .returning({ step: integerField('iterationNo') }),
  );
  // Update progress using the just-accepted receipt only. Late receipts are
  // evidence for reconciliation but cannot advance a new owner's progress.
  const increment = (field: SQLWrapper, value?: number) =>
    value === undefined ? undefined : sql`coalesce(${field},0)+${value}`;
  const usage = result.usage;
  return db
    .with(accepted)
    .update(op)
    .set({
      stepCount: sql`greatest(coalesce(${op.stepCount},0),${accepted.step})`,
      processingTimeMs: sql`least(2147483647,greatest(0,extract(epoch from (clock_timestamp()-coalesce(${op.startedAt},${op.createdAt})))*1000))::int`,
      totalCost: increment(op.totalCost, usage?.cost),
      totalInputTokens: increment(op.totalInputTokens, usage?.totalInputTokens),
      totalOutputTokens: increment(op.totalOutputTokens, usage?.totalOutputTokens),
      totalTokens: increment(op.totalTokens, usage?.totalTokens),
      updatedAt: completedAt,
    })
    .from(accepted)
    .where(
      and(
        eq(op.id, keys.turnId),
        eq(op.status, 'idle'),
        sql`${op.metadata}#>>'{loop,phase}'='dispatched'`,
        sql`${op.metadata}#>>'{loop,attemptId}'=${keys.attemptId}`,
        sql`${op.metadata}#>>'{loop,epoch}'=${String(keys.epoch)}`,
      ),
    )
    .returning({ acceptedSeq: sql<number>`(${op.metadata}#>>'{loop,acceptedSeq}')::int` });
}
