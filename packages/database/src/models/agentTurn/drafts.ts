import { and, eq, sql } from 'drizzle-orm';

import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { taskData, taskId, taskTypes } from './tasks';

/** A completed model request owns at most its own unprojected answer. Never
 * persist the growing transcript on a wait, a command or the operation. Only
 * new or revised drafts are written. The final history transaction retires them. */
export async function saveDrafts(
  db: LobeChatDatabase,
  turnId: string,
  runs: { attemptId: string; wire: string }[],
) {
  if (!runs.length) return;
  const items = runs.map(({ attemptId, wire }, ordinal) => ({
    id: taskId('model', turnId, attemptId),
    draft: { ordinal, wire },
  }));
  const result = await db.execute<{ matched: string }>(sql`
  with input as (select * from jsonb_to_recordset(${JSON.stringify(items)}::jsonb) as d(id uuid,draft jsonb)),
  available as (select t.id, d.draft from ${tasks} t join input d on t.id=d.id
    where t.type=${taskTypes.model} and t.inference_id=${turnId} and t.status <> 'dispatched'),
  changed as (update ${tasks} t set metadata=jsonb_set(t.metadata,'{draft}',a.draft)
    from available a where t.id=a.id and coalesce(t.metadata->'draft', 'null'::jsonb) <> a.draft)
  select count(distinct id) as matched from available`);
  if (Number(result.rows[0]?.matched) !== items.length)
    throw new Error('Missing or duplicate draft attempt');
}

function draftScope(turnId: string) {
  return and(
    eq(tasks.inferenceId, turnId),
    eq(tasks.type, taskTypes.model),
    sql`jsonb_exists(${taskData},'draft')`,
  );
}
export function readDrafts(db: LobeChatDatabase, turnId: string) {
  return db
    .select({ wire: sql<string>`${taskData}->'draft'->>'wire'` })
    .from(tasks)
    .where(draftScope(turnId))
    .orderBy(sql`(${taskData}->'draft'->>'ordinal')::int`);
}
export function retireDrafts(db: LobeChatDatabase, turnId: string) {
  return db
    .update(tasks)
    .set({ metadata: sql`${taskData}-'draft'` })
    .where(draftScope(turnId));
}
