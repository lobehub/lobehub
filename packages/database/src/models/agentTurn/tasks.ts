import { createHash } from 'node:crypto';

import { and, eq, sql } from 'drizzle-orm';

import { asyncTasks } from '../../schemas/asyncTask';

/** Internal work is addressed by domain and a host-validated business key.
 * A retry and a race on the same key contend on the existing UUID PK. */
export function taskId(...parts: (string | number)[]) {
  const hex = createHash('sha256')
    .update(JSON.stringify(['agent-turn', 1, ...parts]))
    .digest('hex');
  // UUIDv8 reserves a short prefix for bounded repair by PK. The row type
  // must also match. UUIDs from other producers in this range stay untouched.
  return [
    'a17' + hex.slice(3, 8),
    hex.slice(8, 12),
    '8' + hex.slice(13, 16),
    '8' + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-');
}

export type TaskOwner = { userId: string; workspaceId?: string | null };
export const taskScope = (owner: TaskOwner) => ({
  userId: owner.userId,
  workspaceId: owner.workspaceId ?? null,
});

export const taskTypes = {
  model: 'agent.turn.model',
  approval: 'agent.turn.approval',
  input: 'agent.turn.input',
  tool: 'agent.turn.tool',
  proxy: 'agent.turn.proxy',
  wait: 'agent.turn.wait',
  delegate: 'agent.turn.delegate',
} as const;
export const taskWindow = {
  first: 'a1700000-0000-0000-0000-000000000000',
  end: 'a1800000-0000-0000-0000-000000000000',
};
export const privateTask = () => sql`coalesce(${asyncTasks.type},'') like 'agent.turn.%'`;
export const byTask = (type: string, id: string) =>
  and(eq(asyncTasks.type, type), eq(asyncTasks.id, id));
export const taskData = asyncTasks.metadata;

export const field = <T = string>(key: string) => sql<T>`${taskData}->>${key}::text`.as(key);
export const jsonField = <T>(key: string) => sql<T>`${taskData}->${key}::text`.as(key);
export const integerField = (key: string) => sql<number>`(${taskData}->>${key}::text)::int`.as(key);
export const timeField = (key: string) =>
  sql<Date | null>`(${taskData}->>${key}::text)::timestamptz`.mapWith(asyncTasks.createdAt).as(key);
