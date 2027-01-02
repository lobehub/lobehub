import { and, asc, eq, gt, inArray, or, type SQL, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import { attachedOperationSource } from '@/database/utils/operationSource';
import type { DeletionScope } from '@/database/utils/turnDeletion';
import type { HostStore } from '@/server/services/redis/agentRuntimeHost';
import { turnLog } from '@/server/utils/goAgentRuntimeLog';

import type { TurnServices } from './services';
import { endUnstarted } from './unstarted';

const queue = 'turn:deleted';
const pageSize = 500;
const drainSize = 64;
/** Longer than a purge may take, which waits for the turn to end. */
const leaseMs = 2 * 60_000;

// Lock each layer of the cascade in a separate statement. After a wait on
// a concurrent INSERT's FK lock, READ COMMITTED needs a new snapshot to see
// that insert. Keep the descendant IDs in PostgreSQL, even for large accounts.
async function lockSources(tx: Transaction, ...queries: (SQL | undefined)[]) {
  const counts = queries.flatMap((query) =>
    query ? [sql`(select count(*) from (${query} order by id for update) locked)`] : [],
  );
  if (counts.length) await tx.execute(sql`select ${sql.join(counts, sql`, `)}`);
}

// A session or group is a source only through rows the FK cascade deletes.
// Dropping a membership cannot retire a referenced agent's other work.
// Scalar arrays let PostgreSQL combine the FK indexes under OR.
async function owned(tx: Transaction, scope: DeletionScope) {
  if ('topicIds' in scope) return inArray(op.topicId, scope.topicIds);
  if ('threadIds' in scope) return inArray(op.threadId, scope.threadIds);
  if ('workspaceId' in scope) return eq(op.workspaceId, scope.workspaceId);

  let account: SQL | undefined;
  let visitor: SQL | undefined;
  let agent: SQL | undefined;
  let group: SQL | undefined;
  let session: SQL | undefined;
  if ('agentIds' in scope) agent = sql`agent_id=any(${sql.param(scope.agentIds)}::text[])`;
  else if ('groupIds' in scope) group = sql`group_id=any(${sql.param(scope.groupIds)}::text[])`;
  else if ('sessionIds' in scope)
    session = sql`session_id=any(${sql.param(scope.sessionIds)}::text[])`;
  else {
    // Deleting a primary owner also deletes their workspaces, including work
    // created by other members. Only interactive account erasure explicitly
    // deletes topics posted by the visitor; batch erasure follows the FKs.
    const users = sql`${sql.param('userId' in scope ? [scope.userId] : scope.userIds)}::text[]`;
    const workspaces = sql`select id from workspaces where primary_owner_id=any(${users})`;
    await lockSources(tx, workspaces);
    account = sql`(user_id=any(${users}) or workspace_id=any(array(${workspaces})))`;
    if ('userId' in scope) visitor = sql`sender_id=any(${users})`;
    const groups = sql`select id from chat_groups where ${account}`;
    const agents = sql`select id from agents where ${account}`;
    const sessions = sql`select id from sessions where ${account}`;
    await lockSources(tx, groups, agents, sessions);
    group = sql`group_id=any(array(${groups}))`;
    agent = sql`agent_id=any(array(${agents}))`;
    session = sql`session_id=any(array(${sessions}))`;
  }
  const topics = sql`select id from topics where ${or(account, visitor, agent, group, session)}`;
  const threadFilter = or(account, agent, group);
  const threads = threadFilter && sql`select id from threads where ${threadFilter}`;
  await lockSources(tx, topics, threads);
  return or(
    account,
    agent,
    sql`${op.topicId}=any(array(${topics}))`,
    threads && sql`${op.threadId}=any(array(${threads}))`,
  );
}

/**
 * Notes the turns that lose their conversation, in the transaction that deletes
 * it. They are locked until that has committed or rolled back, and the deletion
 * fails when they cannot be noted, since nothing finds them afterwards. So all
 * are noted in the main store, whichever one has the keys of a turn.
 *
 * @returns whether there are any
 */
export async function noteDeleted(
  tx: Transaction,
  scope: DeletionScope,
  { deploymentId, store }: { deploymentId: string; store: HostStore },
) {
  const targets = await owned(tx, scope);
  let after: string | undefined;
  for (;;) {
    const rows: { id: string }[] = await tx
      .select({ id: op.id })
      .from(op)
      .where(
        and(
          targets,
          sql`${op.metadata} #>> '{turn,deploymentId}'=${deploymentId}`,
          after ? gt(op.id, after) : undefined,
        ),
      )
      .orderBy(asc(op.id))
      .limit(pageSize)
      .for('update');
    await store.enqueue(
      queue,
      rows.map(({ id }) => id),
    );
    if (rows.length < pageSize) return !!after || rows.length > 0;
    after = rows.at(-1)!.id;
  }
}

/** Waits for a deletion that is still open, and then tells whether it took place. */
const isDetached = (db: LobeChatDatabase, turnId: string) =>
  db.transaction(async (tx) => {
    const [row] = await tx.select({ id: op.id }).from(op).where(eq(op.id, turnId)).for('update');
    if (!row) return true;
    const attached = await tx
      .select({ id: op.id })
      .from(op)
      .where(and(eq(op.id, turnId), attachedOperationSource()));
    return attached.length === 0;
  });

type DrainServices = Pick<TurnServices, 'db' | 'purge' | 'report' | 'stores'>;

/**
 * Stops the turns whose conversation was deleted, and removes what the engine
 * keeps of them. Doing it twice changes nothing.
 *
 * @returns whether more may be waiting
 */
export async function drainDeleted(services: DrainServices) {
  // One that cannot be reached holds up none that wait in the other.
  const drained = await Promise.allSettled(
    services.stores.all.map((store) => drain(services, store)),
  );
  if (drained.some((result) => result.status === 'fulfilled' && result.value)) return true;
  for (const result of drained) if (result.status === 'rejected') throw result.reason;
  return false;
}

async function drain({ db, purge, report }: DrainServices, store: HostStore) {
  const turns = await store.claim(queue, drainSize, leaseMs);
  await pMap(
    turns,
    async (turnId) => {
      try {
        if (await isDetached(db, turnId)) {
          // One the engine never got would wait for it forever.
          await endUnstarted(db, turnId, report);
          await purge(turnId);
        }
        await store.done(queue, turnId);
      } catch (error) {
        turnLog.error('Could not purge a deleted turn yet', { error, operationId: turnId });
      }
    },
    { concurrency: 8 },
  );
  return turns.length === drainSize;
}
