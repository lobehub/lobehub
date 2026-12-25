import type { TaskItem, TaskQueuedRun, TaskStatus } from '@lobechat/types';
import { and, eq, isNull, ne, sql } from 'drizzle-orm';

import { tasks } from '../../schemas/task';
import type { LobeChatDatabase } from '../../type';
import { notTrashed } from '../../utils/softDelete';
import { type TaskModelContext, taskOwnership } from './context';

/** Whose concurrent-run cap the waiting runs share: a Workspace's, else one user's own. */
export interface TaskRunQueueOwner {
  userId: string;
  workspaceId?: string | null;
}

const queuedAt = sql`${tasks.context} -> 'queuedRun' ->> 'queuedAt'`;

// COALESCE, not `IS NULL`: see jsonbNullTest.test.ts.
const hasQueuedRun = sql`COALESCE(${tasks.context} -> 'queuedRun' ->> 'id', '') <> ''`;

const queuedBy = ({ userId, workspaceId }: TaskRunQueueOwner) =>
  and(
    workspaceId
      ? eq(tasks.workspaceId, workspaceId)
      : and(eq(tasks.createdByUserId, userId), isNull(tasks.workspaceId)),
    notTrashed(tasks.isDeleted),
    hasQueuedRun,
  );

/** Whether this run is the one waiting on the task; null: that none waits. */
export const queuedRunIs = (runId: string | null) =>
  sql`COALESCE(${tasks.context} -> 'queuedRun' ->> 'id', '') = ${runId ?? ''}`;

const withoutQueuedRun = () => ({
  context: sql`${tasks.context} - 'queuedRun'`,
  updatedAt: new Date(),
});

/**
 * Puts a run on the task's context to wait for a free slot, only while the task
 * still is as the caller read it. Returns null when it changed first.
 */
export const queueRun = async (
  ctx: TaskModelContext,
  id: string,
  current: { queuedRunId?: string; status: string },
  run: TaskQueuedRun,
): Promise<TaskItem | null> => {
  const [task] = await ctx.db
    .update(tasks)
    .set({
      context: sql`coalesce(${tasks.context}, '{}'::jsonb) || jsonb_build_object('queuedRun', ${JSON.stringify(run)}::jsonb)`,
      status: run.status satisfies TaskStatus,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(tasks.id, id),
        eq(tasks.status, current.status),
        queuedRunIs(current.queuedRunId ?? null),
        taskOwnership(ctx),
      ),
    )
    .returning();

  return task ?? null;
};

/** Takes the waiting run off the task; with `runId`, only that one. */
export const clearQueuedRun = async (
  ctx: TaskModelContext,
  id: string,
  runId?: string,
): Promise<boolean> => {
  const cleared = await ctx.db
    .update(tasks)
    .set(withoutQueuedRun())
    .where(
      and(
        eq(tasks.id, id),
        taskOwnership(ctx),
        runId ? queuedRunIs(runId) : hasQueuedRun,
      ),
    )
    .returning({ id: tasks.id });
  return cleared.length > 0;
};

/** Withdraws the waiting run on request; false once its start has claimed the task. */
export const cancelQueuedRun = async (ctx: TaskModelContext, id: string): Promise<boolean> => {
  const canceled = await ctx.db
    .update(tasks)
    .set(withoutQueuedRun())
    .where(
      and(
        eq(tasks.id, id),
        ne(tasks.status, 'running'),
        taskOwnership(ctx),
        hasQueuedRun,
      ),
    )
    .returning({ id: tasks.id });
  return canceled.length > 0;
};

/** Takes a run off the queue even when whoever asked for it no longer sees the task. */
export const dropQueuedRun = async (
  db: LobeChatDatabase,
  owner: TaskRunQueueOwner,
  id: string,
  runId: string,
): Promise<void> => {
  await db
    .update(tasks)
    .set(withoutQueuedRun())
    .where(and(eq(tasks.id, id), queuedBy(owner), queuedRunIs(runId)));
};

/** The tasks of one cap whose run waits for a slot, longest waiting first. */
export const listQueuedRuns = async (
  db: LobeChatDatabase,
  owner: TaskRunQueueOwner,
  limit: number,
): Promise<TaskItem[]> =>
  db.select().from(tasks).where(queuedBy(owner)).orderBy(queuedAt, tasks.id).limit(limit);

/** One task of the queue as it is now; undefined once its run started or was withdrawn. */
export const findQueuedRun = async (
  db: LobeChatDatabase,
  owner: TaskRunQueueOwner,
  id: string,
): Promise<TaskItem | undefined> => {
  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), queuedBy(owner)))
    .limit(1);
  return task;
};
