import type { LoopViewSnapshot } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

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
} from './tasks';

type Draft = Pick<LoopViewSnapshot, 'attemptId' | 'text' | 'context' | 'viewSeq'> & {
  publicSeq: number;
};
export type Wait = {
  deploymentId: string;
  epoch: number;
  digest: string;
  deadline: Date;
  seenSeq: number;
  turnId: string;
  parkId: string;
  waitFor: string[];
  parkedView: Draft | null;
  recovery: string;
};

export const waits = new QueryBuilder()
  .select({
    id: tasks.id,
    turnId: tasks.inferenceId,
    epoch: integerField('epoch'),
    deploymentId: field<string>('deploymentId'),
    recovery: field<string>('recovery'),
    digest: field<string>('digest'),
    waitFor: jsonField<string[]>('waitFor'),
    parkedView: jsonField<Draft | null>('parkedView'),
    active: sql<boolean>`${tasks.status}='waiting'`.as('active'),
  })
  .from(tasks)
  .where(eq(tasks.type, taskTypes.wait))
  .as('turn_waits');
export const waitKey = (turnId: string, parkId: string) => taskId('wait', turnId, parkId);
export function waitRecord(owner: TaskOwner, { turnId, ...metadata }: Wait) {
  return {
    ...taskScope(owner),
    id: waitKey(turnId, metadata.parkId),
    type: taskTypes.wait,
    inferenceId: turnId,
    status: 'waiting',
    metadata,
  };
}

// A resumed wait remains the most recent safe boundary until superseded.
// Retain just the idempotency decision once its draft is in history.
export function releaseWait(db: LobeChatDatabase, id: string, final = false) {
  return db
    .update(tasks)
    .set({
      status: final ? 'closed' : 'resumed',
      updatedAt: new Date(),
      ...(final && {
        metadata: sql`jsonb_build_object('digest',${taskData}->'digest','epoch',${taskData}->'epoch','seenSeq',${taskData}->'seenSeq')`,
      }),
    })
    .where(
      and(
        eq(tasks.inferenceId, id),
        eq(tasks.type, taskTypes.wait),
        final ? sql`${tasks.status} in ('waiting','resumed')` : eq(tasks.status, 'waiting'),
      ),
    );
}

export async function latestWait(db: LobeChatDatabase, id: string) {
  const [row] = await db
    .select({ value: sql<string>`${taskData}->>'recovery'` })
    .from(tasks)
    .where(
      and(
        eq(tasks.inferenceId, id),
        eq(tasks.type, taskTypes.wait),
        sql`${tasks.status} in ('waiting','resumed')`,
      ),
    );
  return row?.value;
}

export async function waitDigest(db: LobeChatDatabase, turn: string, id: string) {
  const [r] = await db
    .select({ digest: field<string>('digest') })
    .from(tasks)
    .where(byTask(taskTypes.wait, waitKey(turn, id)));
  return r?.digest;
}
