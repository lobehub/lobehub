import type { LoopReservation } from '@lobechat/types';
import { and, eq, gt, inArray, or, type SQL, sql } from 'drizzle-orm';
import pMap from 'p-map';

import { agentOperations as op } from '@/database/schemas';
import type { LobeChatDatabase, Transaction } from '@/database/type';
import type { DeletionScope } from '@/database/utils/loopDeletion';
import { attachedOperationSource } from '@/database/utils/operationSource';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { cleanupDetached, stopDetached } from './cleanup';
import { bindRuntime, records } from './execution';
import { acknowledge, claim, peek, type Pending, retry, schedule } from './work';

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

export const deletionId = (turnId: string) => 'deleted:' + turnId;

// The source and its operations are locked until DELETE has either committed
// or rolled back. The queue carries no messages, object locations or tokens.
export async function prepareDeletion(
  tx: Transaction,
  scope: DeletionScope,
  deployment: LoopDeployment,
) {
  const db = tx as unknown as LobeChatDatabase;
  const client = bindRuntime(db, deployment);
  const targets = await owned(tx, scope);
  let after: string | undefined;
  for (;;) {
    const rows: { id: string; status: string }[] = await tx
      .select({ id: op.id, status: op.status })
      .from(op)
      .where(
        and(
          targets,
          sql`${op.metadata} #>> '{loop,deploymentId}'=${deployment.LOOP_DEPLOYMENT_ID}`,
          after ? gt(op.id, after) : undefined,
        ),
      )
      .orderBy(op.id)
      .limit(128)
      .for('update');
    await pMap(
      rows,
      async ({ id: turnId, status }) => {
        const eventId = deletionId(turnId);
        if (!(await peek(db, 'cleanup', turnId, eventId)))
          await schedule(db, 'cleanup', {
            turnId,
            eventId,
            kind: 'deleted',
            occurredAt: Date.now(),
          });
        if (status === 'running' || status.startsWith('waiting_for_'))
          await stopDetached(db, turnId, await client.dispatch.inspect({ turnId }));
      },
      { concurrency: 8 },
    );
    if (rows.length < 128) return;
    after = rows.at(-1)!.id;
  }
}

async function finishDeletion(db: LobeChatDatabase, deployment: LoopDeployment, item: Pending) {
  const { turnId } = item;
  await db.transaction(async (tx) => {
    const inner = tx as unknown as LobeChatDatabase;
    const client = bindRuntime(inner, deployment);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${turnId},0))`);
    // Lock before checking attachment. An MVCC snapshot taken while DELETE
    // is still open must not turn that deletion into a false cancellation.
    const [row] = await tx.select({ id: op.id }).from(op).where(eq(op.id, turnId)).for('update');
    if (
      row &&
      (
        await tx
          .select({ id: op.id })
          .from(op)
          .where(and(eq(op.id, turnId), attachedOperationSource()))
      )[0]
    ) {
      await acknowledge(inner, item);
      return;
    }
    const runtime = await client.dispatch.inspect({ turnId });
    const grant = await records(inner, turnId).get<LoopReservation>('handoff', 'reservation');
    const admission = await peek(inner, 'admission', turnId, 'admit:' + turnId);
    if (admission) {
      if (!grant?.data.branch) throw new Error('Incomplete reservation evidence');
      await cleanupDetached(inner, turnId, grant.data, runtime, item.occurredAt);
    } else {
      await stopDetached(inner, turnId, runtime);
      await client.trace.retire({ operationId: turnId });
    }
    await client.execution.retire({ turnId, throughEpoch: runtime.epoch, deleted: true });
  });
}

export async function drainDeletedTurns(db: LobeChatDatabase, deployment: LoopDeployment) {
  bindRuntime(db, deployment);
  const events = await claim(db, 'cleanup', 16, 120000);
  for (const event of events) {
    try {
      await finishDeletion(db, deployment, event);
    } catch {
      await retry(db, event).catch(() => undefined);
      console.warn('[AgentLoop] Source cleanup deferred', { turnId: event.turnId });
    }
  }
  return events.length === 16;
}
