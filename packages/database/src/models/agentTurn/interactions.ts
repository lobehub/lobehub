import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { agentLoopOutbox as queue, dueQueue } from '../../schemas/agentLoop';
import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { taskData, taskTypes } from './tasks';
import { toolPredicate } from './toolRequests';

type Interaction = {
  actionId: string;
  binding: string;
  deploymentId: string;
  kind: 'mcp' | 'code';
  version: number;
  round: number;
  phase: 'input' | 'queued' | 'poll' | 'reading' | 'executing' | 'closed';
  responseDigests: Record<string, string>;
  checkpoint?: string | null;
  nextDue?: Date | null;
  deadline: Date;
  updatedAt?: Date;
};
const data = sql`${taskData}->'interaction'`;
const present = sql`jsonb_exists(${taskData},'interaction')`;
const columns = {
  key: tasks.id,
  owner: sql<string>`${tasks.inferenceId}`.as('session_owner'),
  actionId: sql<string>`${taskData}->>'actionId'`.as('session_action'),
  kind: sql<Interaction['kind']>`${data}->>'kind'`.as('session_kind'),
  phase: sql<Interaction['phase']>`${data}->>'phase'`.as('session_phase'),
  binding: sql<string>`${data}->>'binding'`.as('session_binding'),
  deploymentId: sql<string>`${data}->>'deploymentId'`.as('session_deployment'),
  version: sql<number>`(${data}->>'version')::int`.as('session_version'),
  round: sql<number>`(${data}->>'round')::int`.as('session_round'),
  responseDigests: sql<Record<string, string>>`${data}->'responseDigests'`.as('session_digests'),
  checkpoint: sql<string | null>`${data}->>'checkpoint'`.as('session_checkpoint'),
  deadline: sql<Date>`(${data}->>'deadline')::timestamptz`
    .mapWith(tasks.createdAt)
    .as('session_deadline'),
  nextDue: sql<Date | null>`(${data}->>'nextDue')::timestamptz`
    .mapWith(tasks.createdAt)
    .as('session_due'),
};
export const interactions = new QueryBuilder()
  .select(columns)
  .from(tasks)
  .where(and(eq(tasks.type, taskTypes.tool), present))
  .as('interactions');

// The action and its current interaction live on the same async task. Check
// both deadlines in the status query, without loading the encrypted prompt.
// A tool owner can change on continuation, so use inferenceId, not originTurn.
export function hasPendingToolInput(turnId: string, deploymentId: string) {
  return sql<boolean>`exists (
    select 1 from ${tasks}
    where ${tasks.type} = ${taskTypes.tool}
      and ${tasks.inferenceId} = ${turnId}
      and ${tasks.status} in ('pending', 'claimed')
      and (${taskData}->>'deadline')::timestamptz > now()
      and (
        ${tasks.status} = 'pending'
        or (
          ${data}->>'deploymentId' = ${deploymentId}
          and ${data}->>'phase' = 'input'
          and (${data}->>'deadline')::timestamptz > now()
        )
      )
  )`;
}

const eventId = (key: string) => 'session:' + key;
async function reschedule(
  db: LobeChatDatabase,
  item: { key: string; owner: string; deploymentId: string; nextDue: Date | null; version: number },
) {
  const { key, owner, deploymentId, nextDue, version } = item;
  if (!nextDue) {
    await db
      .update(queue)
      .set({ ackAt: new Date() })
      .where(
        and(
          eq(queue.deploymentId, deploymentId),
          eq(queue.eventId, eventId(key)),
          isNull(queue.ackAt),
        ),
      );
    return;
  }
  await db
    .insert(queue)
    .values({
      eventId: eventId(key),
      deploymentId,
      turnId: owner,
      nextAt: nextDue,
      kind: 'session',
      generation: version,
      acceptedSeq: 0,
      handoff: { kind: 'session', key },
    })
    .onConflictDoUpdate({
      target: [queue.deploymentId, queue.eventId],
      set: { turnId: owner, ackAt: null, nextAt: nextDue, generation: version },
    });
}

type Patch = Partial<Omit<Interaction, 'deploymentId' | 'actionId' | 'kind' | 'nextDue'>> & {
  nextDue?: Date | null | 'now';
};
async function patch(
  db: LobeChatDatabase,
  id: string,
  { updatedAt, ...value }: Patch,
  mode: 'create' | 'app' | 'update',
  deploymentId?: string,
) {
  // Both the private session and its due index use the database clock.
  // Store an actual timestamp in JSON, never the symbolic input.
  const payload = sql`${JSON.stringify(value)}::jsonb`;
  const patchData =
    value.nextDue === 'now'
      ? sql`jsonb_set(${payload},'{nextDue}',to_jsonb(date_trunc('milliseconds',now())))`
      : payload;
  const [result] = await db
    .update(tasks)
    .set({
      updatedAt: updatedAt ?? new Date(),
      metadata: sql`jsonb_set(${taskData},'{interaction}',coalesce(${data},'{}'::jsonb)||${patchData})`,
    })
    .where(
      and(
        toolPredicate(id),
        mode === 'create'
          ? sql`not ${present}`
          : mode === 'app'
            ? sql`(not ${present} or (${data}->>'kind'='mcp' and ${data}->>'phase'='closed' and ${data}->>'deploymentId'=${deploymentId}))`
            : present,
      ),
    )
    .returning({
      key: columns.key,
      owner: columns.owner,
      version: columns.version,
      nextDue: columns.nextDue,
      deploymentId: columns.deploymentId,
    });
  if (result && 'nextDue' in value) await reschedule(db, result);
  return result;
}

export async function putInteraction(
  db: LobeChatDatabase,
  { actionId, ...value }: Interaction,
  mode: 'create' | 'once' | 'app' = 'create',
) {
  const item = await patch(
    db,
    actionId,
    value,
    mode === 'app' ? 'app' : 'create',
    value.deploymentId,
  );
  if (!item && mode === 'create') throw new Error('Duplicate tool interaction');
  return item;
}

export function changeInteraction(db: LobeChatDatabase, id: string, update: Patch) {
  return patch(db, id, update, 'update');
}

// Call with the session cancellation transaction so receipts and wakeups commit together.
export async function interruptInteractions(db: LobeChatDatabase, turnId: string) {
  const due = await db
    .update(tasks)
    .set({
      metadata: sql`jsonb_set(${taskData},'{interaction,nextDue}',to_jsonb(now()))`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(tasks.type, taskTypes.tool),
        eq(tasks.inferenceId, turnId),
        present,
        sql`${data}->>'phase'<>'closed'`,
      ),
    )
    .returning({
      key: columns.key,
      owner: columns.owner,
      actionId: columns.actionId,
      version: columns.version,
      nextDue: columns.nextDue,
      deploymentId: columns.deploymentId,
    });
  for (const row of due) await reschedule(db, row);
  return due;
}

export function dueInteractions(db: LobeChatDatabase, deployment: string, capacity: number) {
  const i = interactions;
  return db
    .select({ actionId: i.actionId, owner: i.owner, version: i.version, kind: i.kind })
    .from(queue)
    .innerJoin(i, sql`${i.key}=(${queue.handoff}->>'key')::uuid`)
    .where(
      and(
        eq(queue.deploymentId, deployment),
        eq(queue.kind, 'session'),
        eq(dueQueue(queue), 'session'),
        isNull(queue.ackAt),
        lte(queue.nextAt, sql`now()`),
        eq(i.deploymentId, deployment),
        lte(i.nextDue, sql`now()`),
        eq(queue.generation, i.version),
      ),
    )
    .orderBy(queue.nextAt)
    .limit(capacity);
}
