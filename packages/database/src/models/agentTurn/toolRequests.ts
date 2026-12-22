import type { LoopActionStatus, StepActivatedSkill, WorkRegistrationIntent } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { closeReviews } from './approvals';
import {
  byTask,
  field,
  integerField,
  taskData,
  taskId,
  type TaskOwner,
  taskScope,
  taskTypes,
  timeField,
} from './tasks';

type Job = {
  claimDigest?: string | null;
  claimedEpoch?: number | null;
  claimId?: string | null;
  deadline: Date;
  todoCallStreak?: number;
  dispatchedAt?: Date | null;
  dispatchId: string;
  executor: string;
  expiresAt?: Date | null;
  id: string;
  originTurn: string;
  ownerTurn: string;
  proposal: string;
  registrationDigest: string;
  registrationId: string;
  resourceVersion?: string | null;
  status: LoopActionStatus;
  version: number;
  waitInTurn: boolean;
};
// Private host evidence is never part of the worker's receipt or the
// assistant text. Its scope is the same accepted call and transaction.
export type BuiltinEvidence = {
  // The receipt already holds the list. A host-only marker identifies valid snapshots.
  todo?: { callId: string };
  activation?: Pick<StepActivatedSkill, 'id' | 'name'>;
  work?: {
    intent: WorkRegistrationIntent;
    identifier: string;
    apiName: string;
    callId: string;
    iterationNo: number;
  };
};
type Completion = BuiltinEvidence & {
  actionId: string;
  dispatchId: string;
  receiptId: string;
  digest: string;
  receipt: string;
  acceptedSeq: number;
};

export const actionKey = (id: string) => taskId('tool', id);
export const dispatchKey = (id: string) => taskId('dispatch-tool', id);
export const toolPredicate = (id: string) => byTask(taskTypes.tool, actionKey(id));

/** A tool is one async execution, from registration through its last receipt.
 * The owner may move to a successor, the original dispatch identity cannot. */
const actionFields = {
  key: tasks.id,
  id: sql<string>`${taskData}->>'actionId'`.as('tool_id'),
  dispatchKey: tasks.parentId,
  ownerTurn: sql<string>`${tasks.inferenceId}`.as('tool_owner'),
  originTurn: field<string>('originTurn'),
  registrationId: field<string>('registrationId'),
  registrationDigest: field<string>('registrationDigest'),
  proposal: field<string>('proposal'),
  resourceVersion: field<string | null>('resourceVersion'),
  dispatchId: sql<string>`${taskData}->>'dispatchId'`.as('tool_dispatch'),
  executor: field<string>('executor'),
  todoCallStreak: sql<number | null>`(${taskData}->>'todoCallStreak')::int`.as('tool_todo_streak'),
  waitInTurn: sql<boolean>`(${taskData}->>'waitInTurn')::boolean`.as('tool_wait'),
  status: sql<LoopActionStatus>`${tasks.status}`.as('tool_status'),
  version: integerField('version'),
  deadline: sql<Date>`(${taskData}->>'deadline')::timestamptz`
    .mapWith(tasks.createdAt)
    .as('tool_deadline'),
  claimId: field<string | null>('claimId'),
  claimDigest: field<string | null>('claimDigest'),
  claimedEpoch: integerField('claimedEpoch'),
  expiresAt: timeField('expiresAt'),
  dispatchedAt: timeField('dispatchedAt'),
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
};
// Use the existing metadata GIN for the immutable registration identity.
// Looking it up by the current owner would lose retries after succession.
export const registeredTools = (originTurn: string, registrationId?: string) =>
  new QueryBuilder()
    .select(actionFields)
    .from(tasks)
    .where(
      and(
        eq(tasks.type, taskTypes.tool),
        sql`${taskData} @> ${JSON.stringify({ originTurn, registrationId })}::jsonb`,
      ),
    )
    .as('registered_tools');

export const toolRequests = new QueryBuilder()
  .select(actionFields)
  .from(tasks)
  .where(eq(tasks.type, taskTypes.tool))
  .as('tool_requests');
// Nested selections must contain columns, not the derived relation as a value.
export const actionColumns = Object.fromEntries(
  Object.keys(actionFields).map((k) => [k, toolRequests[k as keyof typeof actionFields]]),
) as Pick<typeof toolRequests, keyof typeof actionFields>;
export const toolResults = new QueryBuilder()
  .select({
    id: tasks.id,
    actionId: sql<string>`${taskData}->>'actionId'`.as('result_action'),
    dispatchId: sql<string>`${taskData}->>'dispatchId'`.as('result_dispatch'),
    dispatchKey: tasks.parentId,
    receiptId: field<string>('receiptId'),
    receipt: field<string>('receipt'),
    digest: field<string>('digest'),
    acceptedSeq: integerField('acceptedSeq'),
  })
  .from(tasks)
  .where(
    and(
      sql`${tasks.type} is not distinct from ${taskTypes.tool}`,
      sql`jsonb_exists(${taskData},'receipt')`,
    ),
  )
  .as('tool_results');

export async function registerTools(db: LobeChatDatabase, owner: TaskOwner, jobs: Job[]) {
  if (!jobs.length) return [];
  // Lock dispatches in stable order, including cross-operation collisions.
  // The PK protects action IDs and the existing parent index covers lookup.
  const keys = jobs.map((j) => dispatchKey(j.dispatchId)).sort();
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(k,1)) from unnest(${sql.param(keys)}::text[]) as ids(k) order by k`,
  );
  const [prior] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.type, taskTypes.tool), inArray(tasks.parentId, keys)))
    .limit(1);
  if (prior || new Set(keys).size !== keys.length) return [];
  return db
    .insert(tasks)
    .values(
      jobs.map(({ id, ownerTurn, status, ...details }) => ({
        ...taskScope(owner),
        id: actionKey(id),
        parentId: dispatchKey(details.dispatchId),
        inferenceId: ownerTurn,
        type: taskTypes.tool,
        status,
        metadata: { ...details, actionId: id },
      })),
    )
    .onConflictDoNothing()
    .returning(actionFields);
}

type Change = Partial<
  Pick<
    Job,
    | 'ownerTurn'
    | 'status'
    | 'version'
    | 'dispatchedAt'
    | 'expiresAt'
    | 'waitInTurn'
    | 'claimDigest'
    | 'claimId'
    | 'claimedEpoch'
    | 'deadline'
    | 'resourceVersion'
  >
> & { updatedAt?: Date };

export async function changeTool(
  db: LobeChatDatabase,
  id: string,
  change: Change,
  ownerTurn?: string,
) {
  const { status, ownerTurn: next, updatedAt, ...patch } = change;
  const [row] = await db
    .update(tasks)
    .set({
      status,
      inferenceId: next,
      updatedAt: updatedAt ?? new Date(),
      metadata: sql`${taskData} || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(and(toolPredicate(id), ownerTurn ? eq(tasks.inferenceId, ownerTurn) : undefined))
    .returning(actionFields);
  if (!row) throw new Error('Tool ownership changed');
  return row;
}

export async function expireTools(
  db: LobeChatDatabase,
  turnId: string,
  ids?: string[],
  force = false,
) {
  const closed = await db
    .update(tasks)
    .set({
      status: sql`case when ${tasks.status}='claimed' then 'unknown' else ${ids ? 'expired' : 'cancelled'} end`,
      metadata: sql`jsonb_set(${taskData},'{version}',to_jsonb((${taskData}->>'version')::int+1))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(tasks.type, taskTypes.tool),
        eq(tasks.inferenceId, turnId),
        ids ? inArray(tasks.id, ids.map(actionKey)) : undefined,
        inArray(tasks.status, ['pending', 'approved', 'claimed']),
        !ids || force ? undefined : sql`(${taskData}->>'deadline')::timestamptz <= now()`,
      ),
    )
    .returning(actionFields);
  await closeReviews(
    db,
    turnId,
    closed.map((row) => row.id),
    !!ids,
  );
  return closed;
}

// Resolve the exact host-accepted receipt by primary key. Recheck its scope
// and evidence before returning the private result, including after a restart.
export async function readTodoReceipt(
  db: LobeChatDatabase,
  owner: TaskOwner,
  turnId: string,
  key: string,
) {
  const [row] = await db
    .select({
      actionId: sql<string>`${taskData}->>'actionId'`,
      dispatchId: sql<string>`${taskData}->>'dispatchId'`,
      receipt: sql<string>`${taskData}->>'receipt'`,
    })
    .from(tasks)
    .where(
      and(
        byTask(taskTypes.tool, key),
        // Approval after a seal moves execution to a successor. The registration's
        // immutable origin still belongs to the predecessor.
        eq(tasks.inferenceId, turnId),
        eq(tasks.status, 'completed'),
        eq(tasks.userId, owner.userId),
        sql`${taskData} @> ${JSON.stringify({ executor: 'adapter', todo: {} })}::jsonb`,
        sql`${tasks.workspaceId} IS NOT DISTINCT FROM ${owner.workspaceId ?? null}`,
      ),
    );
  return row;
}

// The existing metadata GIN narrows the selection to this turn and
// evidence kind. Never fetch unrelated receipt or proposal bodies.
export function builtinEvidence<K extends keyof BuiltinEvidence>(
  db: LobeChatDatabase,
  owner: TaskOwner,
  turnId: string,
  kind: K,
) {
  return db
    .select({
      actionId: sql<string>`${taskData}->>'actionId'`,
      data: sql<NonNullable<BuiltinEvidence[K]>>`${taskData}->${kind}::text`,
    })
    .from(tasks)
    .where(
      and(
        eq(tasks.type, taskTypes.tool),
        eq(tasks.status, 'completed'),
        eq(tasks.userId, owner.userId),
        sql`${tasks.workspaceId} is not distinct from ${owner.workspaceId ?? null}`,
        sql`${taskData} @> ${JSON.stringify({ originTurn: turnId, executor: 'adapter', [kind]: {} })}::jsonb`,
      ),
    )
    .orderBy(sql`(${taskData}->>'acceptedSeq')::bigint`, tasks.id);
}

export async function completeTool(db: LobeChatDatabase, owner: TaskOwner, data: Completion) {
  const { actionId, dispatchId, ...value } = data;
  const [stored] = await db
    .update(tasks)
    .set({ metadata: sql`${taskData} || ${JSON.stringify(value)}::jsonb` })
    .where(
      and(
        toolPredicate(actionId),
        eq(tasks.parentId, dispatchKey(dispatchId)),
        sql`${tasks.userId} is not distinct from ${owner.userId}`,
        sql`${tasks.workspaceId} is not distinct from ${owner.workspaceId ?? null}`,
        sql`${taskData}->>'dispatchId'=${dispatchId} and not jsonb_exists(${taskData},'receipt')`,
      ),
    )
    .returning({ id: tasks.id });
  if (!stored) throw new Error('Tool receipt conflict');
}
