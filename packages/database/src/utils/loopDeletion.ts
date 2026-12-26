import { and, asc, type SQL, sql } from 'drizzle-orm';

import { agents, chatGroups, sessions, threads, type topics, workspaces } from '../schemas';
import type { LobeChatDatabase, Transaction } from '../type';

type BatchKey = 'agentIds' | 'groupIds' | 'sessionIds' | 'threadIds' | 'topicIds' | 'userIds';
type BatchScope = { [K in BatchKey]: Record<K, string[]> }[BatchKey];

export type DeletionScope = { userId: string } | { workspaceId: string } | BatchScope;

type PrepareDeletion = (tx: Transaction, scope: DeletionScope) => Promise<void>;

// The database package also runs in migrations, tests and self-hosted builds
// without a worker. Only the configured server supplies this dependency.
let prepare: PrepareDeletion | undefined;
export function registerLoopDeletion(handler?: PrepareDeletion) {
  prepare = handler;
}

/** Only pass rows locked in this transaction, after all authorization checks. */
export async function prepareLoopDeletion(tx: Transaction, scope: DeletionScope) {
  const handler = prepare;
  if (!handler) return;
  if ('userId' in scope || 'workspaceId' in scope) return handler(tx, scope);
  const batches = async (values: string[], build: (ids: string[]) => BatchScope) => {
    const ids = [...new Set(values)];
    for (let i = 0; i < ids.length; i += 256) {
      await handler(tx, build(ids.slice(i, i + 256)));
    }
  };
  if ('agentIds' in scope) return batches(scope.agentIds, (agentIds) => ({ agentIds }));
  if ('groupIds' in scope) return batches(scope.groupIds, (groupIds) => ({ groupIds }));
  if ('sessionIds' in scope) return batches(scope.sessionIds, (sessionIds) => ({ sessionIds }));
  if ('threadIds' in scope) return batches(scope.threadIds, (threadIds) => ({ threadIds }));
  if ('topicIds' in scope) return batches(scope.topicIds, (topicIds) => ({ topicIds }));
  return batches(scope.userIds, (userIds) => ({ userIds }));
}

type Target =
  | typeof agents
  | typeof chatGroups
  | typeof sessions
  | typeof threads
  | typeof topics
  | typeof workspaces;

// Reuse the caller's transaction when deleting a source as part of a larger
// aggregate. The final DELETE must use the returned predicate, even when empty.
export async function loopDeleteFilter(tx: Transaction, table: Target, where: SQL | undefined) {
  if (!prepare) return where;
  const rows = await tx
    .select({ id: table.id })
    .from(table)
    .where(where)
    .orderBy(asc(table.id))
    .for('update');
  const ids = rows.map((row) => row.id);
  if (table === workspaces) {
    for (const workspaceId of ids) await prepareLoopDeletion(tx, { workspaceId });
  } else if (table === agents) await prepareLoopDeletion(tx, { agentIds: ids });
  else if (table === sessions) await prepareLoopDeletion(tx, { sessionIds: ids });
  else if (table === chatGroups) await prepareLoopDeletion(tx, { groupIds: ids });
  else if (table === threads) await prepareLoopDeletion(tx, { threadIds: ids });
  else await prepareLoopDeletion(tx, { topicIds: ids });
  return and(where, sql`${table.id}=any(${sql.param(ids)}::text[])`);
}

// Capture only authorized rows, hold their locks through the delete, and use
// exactly those IDs. A restore or ownership change that won the race is safe.
export async function deleteLoopSource<T>(
  db: LobeChatDatabase,
  table: Target,
  where: SQL | undefined,
  remove: (tx: Pick<LobeChatDatabase, 'delete'>, filter: SQL | undefined) => PromiseLike<T>,
): Promise<T> {
  if (!prepare) return remove(db, where);
  return db.transaction(async (tx) => remove(tx, await loopDeleteFilter(tx, table, where)));
}
