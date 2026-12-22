import type { LoopActionStatus } from '@lobechat/types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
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
import { actionKey } from './toolRequests';

type Call = {
  id: string;
  parentActionId: string;
  position: number;
  name: string;
  definitionVersion: string;
  argsDigest: string;
  sealedArguments: string;
  status: LoopActionStatus;
  version: number;
  dispatchedAt: Date | null;
};
export const proxyKey = (id: string) => taskId('proxy', id);
export const proxyRequests = new QueryBuilder()
  .select({
    key: tasks.id,
    parentKey: tasks.parentId,
    id: field<string>('proxyId'),
    parentActionId: field<string>('parentActionId'),
    position: integerField('position'),
    name: field<string>('name'),
    definitionVersion: field<string>('definitionVersion'),
    argsDigest: field<string>('argsDigest'),
    sealedArguments: field<string>('sealedArguments'),
    version: integerField('proxyVersion'),
    decisionDigest: field<string | null>('decisionDigest'),
    resultDigest: field<string | null>('resultDigest'),
    dispatchedAt: timeField('dispatchedAt'),
    status: sql<LoopActionStatus>`${tasks.status}`.as('proxy_status'),
  })
  .from(tasks)
  .where(eq(tasks.type, taskTypes.proxy))
  .as('proxy_requests');

// The parent row is locked and the caller derives the logical ID exclusively
// from the parent ID and next position. A replay contends on the same PK.
export function startProxy(
  db: LobeChatDatabase,
  owner: TaskOwner & { id: string },
  { id, status, version, ...body }: Call,
) {
  return db.insert(tasks).values({
    ...taskScope(owner),
    type: taskTypes.proxy,
    id: proxyKey(id),
    inferenceId: owner.id,
    parentId: actionKey(body.parentActionId),
    status,
    metadata: { ...body, proxyId: id, proxyVersion: version },
  });
}
const bump = () =>
  sql`jsonb_set(${taskData},'{proxyVersion}',to_jsonb((${taskData}->>'proxyVersion')::int+1))`;
export function changeProxy(
  db: LobeChatDatabase,
  id: string,
  expected: LoopActionStatus,
  {
    status,
    ...patch
  }: {
    decisionDigest?: string;
    dispatchedAt?: Date;
    resultDigest?: string | null;
    status: LoopActionStatus;
  },
) {
  return db
    .update(tasks)
    .set({
      status,
      updatedAt: new Date(),
      metadata: sql`${bump()} || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(and(byTask(taskTypes.proxy, proxyKey(id)), eq(tasks.status, expected)))
    .returning({ id: tasks.id });
}

export function abortProxies(db: LobeChatDatabase, parent: string) {
  return db
    .update(tasks)
    .set({
      updatedAt: new Date(),
      status: sql`case when ${tasks.status}='claimed' then 'unknown' else 'cancelled' end`,
      metadata: bump(),
    })
    .where(
      and(
        eq(tasks.type, taskTypes.proxy),
        eq(tasks.parentId, actionKey(parent)),
        inArray(tasks.status, ['pending', 'approved', 'claimed']),
      ),
    );
}
