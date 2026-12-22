import type { AgentSenderMetadata } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as work } from '../../schemas/asyncTask';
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
} from './tasks';
import { actionKey } from './toolRequests';

type Input = {
  resultOf?: string;
  command: string;
  commandId: string;
  scopeKey: string;
  seq: number;
  turnId: string;
  digest: string;
  kind: string;
  agentSender?: AgentSenderMetadata;
};

export const commandKey = (scope: string, id: string) => taskId('input', scope, id);

// An input has two independent keys. Its PK fences a repeated client ID
// across the workspace. Its indexed parent locates a position in this turn
// without filtering the entire command history on every Sync.
const commandPosition = (turnId: string, seq: number) =>
  seq === 1 ? taskId('launch', turnId) : taskId('position', turnId, seq);

/** Async inputs are accepted under the operation lock. No prompt is copied
 * for the initiating send. The PK excludes actor ID within a workspace. */
export async function acceptInput(db: LobeChatDatabase, owner: TaskOwner, input: Input) {
  const { turnId, resultOf, ...metadata } = input;
  const scope = owner.workspaceId ? 'workspace:' + owner.workspaceId : 'user:' + owner.userId;
  if (scope !== input.scopeKey || !input.commandId || input.commandId.length > 512)
    throw new Error('Invalid command scope');
  return db
    .insert(work)
    .values({
      ...taskScope(owner),
      id: commandKey(scope, input.commandId),
      parentId: commandPosition(turnId, input.seq),
      type: taskTypes.input,
      status: 'accepted',
      metadata: resultOf ? { ...metadata, resultKey: actionKey(resultOf) } : metadata,
      inferenceId: turnId,
    })
    .onConflictDoNothing()
    .returning({ id: work.id });
}

export const commands = new QueryBuilder()
  .select({
    id: work.id,
    position: work.parentId,
    // Before positional reads the parent held the action key directly.
    resultKey: sql<
      string | null
    >`case when ${taskData}->>'kind'='receipt' then coalesce((${taskData}->>'resultKey')::uuid,${work.parentId}) end`.as(
      'result_key',
    ),
    turnId: sql<string>`${work.inferenceId}`.as('input_turn'),
    scopeKey: field<string>('scopeKey'),
    commandId: field<string>('commandId'),
    digest: field<string>('digest'),
    kind: field<string>('kind'),
    command: field<string>('command'),
    seq: integerField('seq'),
    createdAt: work.createdAt,
    agentSender: jsonField<AgentSenderMetadata | null>('agentSender'),
    successorTurnId: field<string | null>('successorTurnId'),
  })
  .from(work)
  .where(sql`${work.type} is not distinct from ${taskTypes.input}`)
  .as('turn_inputs');

// The caller validates a contiguous range against the locked operation.
// A long cold replay uses the existing inference_id index instead of a
// potentially unbounded list of parameters.
export const commandWindow = (turnId: string, first: number, last: number) => {
  const count = last - first + 1;
  if (count <= 0 || count > 64) return;
  const positions = Array.from({ length: count }, (_, i) => commandPosition(turnId, first + i));
  return and(
    inArray(commands.position, positions),
    sql`${commands.turnId} is not distinct from ${turnId}`,
  );
};

export async function linkSuccessor(db: LobeChatDatabase, id: string, turnId: string) {
  const [linked] = await db
    .update(work)
    .set({
      status: 'forwarded',
      metadata: sql`jsonb_set(${taskData},'{successorTurnId}',to_jsonb(${turnId}::text))`,
    })
    .where(and(byTask(taskTypes.input, id), eq(work.status, 'accepted')))
    .returning({ id: work.id });
  if (!linked) throw new Error('Follow-up already consumed');
}
