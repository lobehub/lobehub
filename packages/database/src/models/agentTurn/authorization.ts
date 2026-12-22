import { and, eq, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { field, integerField, jsonField, taskData, taskId, taskTypes } from './tasks';

/** The original accepted input owns the execution parameters. They are never
 * loaded from the progress row, shared with clients or included in command RPC. */
export const startInput = (turnId: string) =>
  and(
    eq(tasks.parentId, taskId('launch', turnId)),
    // The launch parent key is the lookup. The other columns are guards.
    // A rare task type or a new tenant may be absent from planner statistics.
    sql`${tasks.type} is not distinct from ${taskTypes.input} and ${tasks.inferenceId} is not distinct from ${turnId}`,
    sql`${taskData}->>'kind'='start' and ${taskData}->>'seq'='1'`,
  );
export const launchData = {
  digest: sql<string>`${taskData}->>'planDigest'`,
  hostContext: sql<string | null>`${taskData}->>'hostContext'`,
  hostSources: sql<unknown>`${taskData}->'sources'`,
  rebuild: sql<string>`${taskData}->>'rebuild'`,
  plan: sql<string>`${taskData}->>'plan'`,
  stamp: sql<string>`xmin::text || '/' || ctid::text`,
};

export type GrantChange = {
  source: 'tool' | 'material';
  op: 'add' | 'remove' | 'replace';
  key: string;
  version: string;
};
type Authorization = {
  anchor: number;
  revision: string;
  previousRevision?: string;
  policyVersion: string;
  changes: GrantChange[];
};

/** An authorization receipt is immutable. Store the changed grants and
 * hashes only, not a second document, tool catalog or execution plan. */
export async function confirmGrants(db: LobeChatDatabase, turnId: string, delta: Authorization) {
  const key = taskId('authorize', turnId, delta.revision);
  const inserted =
    await db.execute(sql`insert into async_tasks(id,user_id,workspace_id,type,status,inference_id,metadata)
    select ${key}::uuid,user_id,workspace_id,${taskTypes.approval},'confirmed',id,${JSON.stringify(delta)}::jsonb
    from agent_operations where id=${turnId} returning id`);
  if (inserted.rows.length !== 1) throw new Error('Operation missing while confirming grants');
}

export const grantReceipts = new QueryBuilder()
  .select({
    turnId: sql<string>`${tasks.inferenceId}`.as('grant_turn'),
    revision: field<string>('revision'),
    previousRevision: field<string | null>('previousRevision'),
    anchor: integerField('anchor'),
    policyVersion: field<string>('policyVersion'),
    changes: jsonField<GrantChange[]>('changes'),
  })
  .from(tasks)
  .where(eq(tasks.type, taskTypes.approval))
  .as('grants');
