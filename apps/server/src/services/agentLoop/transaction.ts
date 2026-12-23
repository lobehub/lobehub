import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { and, eq, exists, isNull, sql } from 'drizzle-orm';

import {
  agentOperations,
  agents,
  agentShares,
  messages,
  threads,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { matchesSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { Command } from '@/server/modules/AgentLoop/proto/control_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { directoryChanged } from './agentDirectory';
import { senderScope } from './channelBinding';
import { childThreadScope } from './childThread';
import { directoryStamp } from './deviceDirectory';
import { documentReadStamp } from './documentReads';
import { bindEpoch, bindRuntime, connection, readHead, records, transact } from './execution';
import { readLaunch } from './planProjection';
import { hostSources, PlanChanged, sourceClock } from './sources';
import {
  conflict,
  fenced,
  invalid,
  type LockedTurn,
  type LoopState,
  loopState,
  operationLink,
  revoked,
  sha256,
  stateSchema,
} from './state';
import { visibleThread } from './threadScope';
import { currentWebhook } from './webhook';

export async function readTurn(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  lock = false,
): Promise<LockedTurn> {
  if (!turnId || turnId.length > 256) invalid();
  const query = db
    .select({
      agentId: agentOperations.agentId,
      appContext: agentOperations.appContext,
      chatGroupId: agentOperations.chatGroupId,
      createdAt: agentOperations.createdAt,
      id: agentOperations.id,
      metadata: agentOperations.metadata,
      model: agentOperations.model,
      processingTimeMs: agentOperations.processingTimeMs,
      provider: agentOperations.provider,
      startedAt: agentOperations.startedAt,
      status: agentOperations.status,
      taskId: agentOperations.taskId,
      threadId: agentOperations.threadId,
      topicId: agentOperations.topicId,
      updatedAt: agentOperations.updatedAt,
      userId: agentOperations.userId,
      workspaceId: agentOperations.workspaceId,
      ...(lock && { xid: sql<string>`pg_current_xact_id()::text` }),
    })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, turnId),
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${deployment.LOOP_DEPLOYMENT_ID}`,
      ),
    );
  const [found] = await (lock ? query.for('update') : query);
  const state = found && loopState(found, deployment.LOOP_DEPLOYMENT_ID);
  if (!state) throw new ConnectError('Turn not found', Code.NotFound);
  const { xid, ...row } = { xid: undefined, ...found };
  const { dispatch } = bindRuntime(db, deployment);
  // Permanent rows must remain readable after Redis retirement. A terminal
  // replay never needs an execution plan to identify the original operation.
  if (!lock && state.phase === 'committed') return { db, row, state, deployment };
  const inspected = dispatch.inspect({ turnId });
  const bound = inspected.then((head) => {
    if (lock) bindEpoch(db, turnId, head.found ? head.epoch : 0n, { xid });
  });
  const [runtime, stored] = await Promise.all([
    inspected,
    readHead<LoopState>(db, turnId, lock, bound),
  ]);
  const live = stored ? stateSchema.parse(stored.data) : state;
  if (live.deploymentId !== state.deploymentId || live.commandDigest !== state.commandDigest)
    fenced();
  // A previous Commit response may have been lost. Only PostgreSQL can
  // confirm that the terminal transaction succeeded.
  if (state.phase === 'committed') {
    return {
      db,
      row,
      state: {
        ...live,
        ...operationLink(state),
        phase: 'committed',
        epoch: state.epoch,
        pending: live.pending,
        pendingCount: live.pendingCount,
      },
      deployment,
      runtime,
      headVersion: stored?.version,
    };
  }
  if (live.phase === 'committed') {
    live.phase = state.phase;
    live.commitDigest = undefined;
    live.commitId = undefined;
  }
  if (runtime.found) {
    if (runtime.epoch < BigInt(state.epoch)) fenced();
    live.acceptedSeq = Number(runtime.acceptedSeq);
    // A lost Append reply cannot permit a new dispatch after stop.
    if (runtime.stopRequested) live.stopRequested = true;
    if (runtime.epoch > BigInt(state.epoch)) {
      // A new lease must cross the DB fence via Acquire before any business
      // write can use it. The previous worker loses authority immediately.
      live.epoch = state.epoch;
      live.phase = 'queued';
      live.leaseUntilMs = undefined;
    } else if (runtime.epoch > 0n) {
      live.leaseUntilMs = Number(runtime.leaseUntilMs) || undefined;
      if (live.epoch !== state.epoch) fenced();
    }
  } else if (state.epoch > 0) {
    throw new ConnectError('EXECUTION_MISSING', Code.DataLoss);
  }
  return { db, row, state: live, deployment, runtime, headVersion: stored?.version };
}

export function withLockedTurn<T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  callback: (turn: LockedTurn) => Promise<T>,
) {
  return lockedTurn(db, deployment, turnId, callback, false);
}

/** Thrown before anything is written. The caller's transaction starts again. */
class BranchRequired extends Error {}

/** Locks are taken in one order: topic, thread, operation, messages. A write to
 * the topic therefore needs its lock before the lock of the operation. */
export function requireBranch(turn: LockedTurn) {
  if (turn.branchLocked === false && turn.row.topicId) throw new BranchRequired();
}

async function lockedTurn<T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  callback: (turn: LockedTurn) => Promise<T>,
  branchLocked: boolean,
): Promise<T> {
  try {
    return await transact(db, async (tx) => {
      if (branchLocked) await lockBranch(tx, turnId);
      const turn = await readTurn(tx, deployment, turnId, true);
      return callback({ ...turn, branchLocked });
    });
  } catch (error) {
    if (branchLocked || !(error instanceof BranchRequired)) throw error;
    return lockedTurn(db, deployment, turnId, callback, true);
  }
}

/** Not `for update`: a new message only has to know that its topic exists, and
 * the holder of an operation lock may insert one. */
export async function lockBranch(db: LobeChatDatabase, turnId: string) {
  // An operation never moves to another topic or thread.
  const [topic] = await db
    .select({
      threadId: sql<
        string | null
      >`(select ${agentOperations.threadId} from ${agentOperations} where ${agentOperations.id}=${turnId})`,
    })
    .from(topics)
    .where(
      sql`${topics.id}=(select ${agentOperations.topicId} from ${agentOperations} where ${agentOperations.id}=${turnId})`,
    )
    .for('no key update');
  if (topic?.threadId)
    await db
      .select({ id: threads.id })
      .from(threads)
      .where(eq(threads.id, topic.threadId))
      .for('no key update');
}

/** For a transaction that also changes the topic or the thread. */
export const withLockedBranch = <T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  callback: (turn: LockedTurn) => Promise<T>,
) => lockedTurn(db, deployment, turnId, callback, true);

// Business transactions serialize on the original operation. The execution
// store separately checks the current epoch and the exact record versions.
export async function controlledTurn<T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  _change: { kind: string; id: string; digest: string; finish?: boolean },
  callback: (turn: LockedTurn) => Promise<T>,
  authorize?: (turn: LockedTurn) => Promise<unknown>,
  serialize: NoInfer<(commit: () => Promise<T>) => Promise<T>> = (commit) => commit(),
) {
  const enter = async (turn: LockedTurn) => {
    if (authorize) await authorize(turn);
    return callback(turn);
  };
  if (!['commit', 'park'].includes(_change.kind))
    return serialize(() => withLockedTurn(db, deployment, turnId, enter));
  return serialize(() =>
    withLockedBranch(db, deployment, turnId, async (turn) => {
      if (turn.state.phase !== 'committed') {
        const { pendingDecisions } = await import('./successor');
        if ((await pendingDecisions(turn.db, turnId)).length) conflict(turn.state, 'INBOX_AHEAD');
      }
      return enter(turn);
    }),
  );
}

export function businessMetadata(state: LoopState) {
  return sql`jsonb_set(coalesce(${agentOperations.metadata},'{}'::jsonb),'{loop}',${JSON.stringify(operationLink(state))}::jsonb)`;
}

export async function writeState(turn: LockedTurn, state: LoopState, _toolCalls = 0) {
  const { db, row } = turn;
  // Do not create an execution namespace again on a terminal replay.
  if (!turn.runtime?.found && state.phase === 'committed' && !turn.headVersion) {
    turn.state = state;
    return;
  }
  turn.headVersion = await records(db, row.id).write('head', 'state', state, turn.headVersion);
  turn.state = state;
}

export async function saveOwnership(turn: LockedTurn, state: LoopState) {
  if (
    !turn.runtime?.found ||
    turn.runtime.epoch !== BigInt(state.epoch) ||
    turn.runtime.claimId !== state.claimId ||
    turn.runtime.workerId !== state.workerId
  )
    fenced();
  const now = new Date();
  await writeState(turn, { ...state, lastHeartbeatMs: now.getTime() });
  const [saved] = await turn.db
    .update(agentOperations)
    .set({ metadata: businessMetadata(state), status: 'running', updatedAt: now })
    .where(
      and(
        eq(agentOperations.id, turn.row.id),
        sql`coalesce((${agentOperations.metadata}->'loop'->>'epoch')::bigint,0) <= ${state.epoch}`,
        sql`${agentOperations.status} in ('running','waiting_for_human','waiting_for_client','waiting_for_async_tool')`,
      ),
    )
    .returning({ id: agentOperations.id });
  if (!saved) fenced();
}

/** The stored plan, whether or not its sources changed since. */
export async function readPlan(turn: LockedTurn) {
  if (!turn.row.agentId) revoked();
  const { plan, history } = await readLaunch(turn.db, turn.row.id);
  turn.history = history;
  return plan;
}

export async function readPlanBundle(turn: LockedTurn) {
  const { db, row, state } = turn;
  if (!row.agentId) revoked();
  const { plan, sources: raw, history } = await readLaunch(db, row.id);
  turn.history = history;
  const sources = raw ? hostSources.parse(raw) : undefined;
  const directory = sources?.deviceDirectory;
  const stamp = directory
    ? directoryStamp(
        row.topicId,
        row.workspaceId,
        sql`${directory.ownerId}::text`,
        sql`${directory.deviceId}::text`,
      )
    : sql`null`;
  const reads = sources?.documentReads;
  const [stored] = await db
    .select({
      directoryRevision: sql<string | null>`${stamp}`,
      ...(reads && { documentReads: documentReadStamp(reads.ids) }),
      clock: sourceClock(
        row.userId,
        row.agentId,
        row.workspaceId,
        state.agentShare?.shareId,
        row.chatGroupId,
        row.topicId,
      ),
    })
    .from(agentOperations)
    .where(eq(agentOperations.id, row.id));
  if (!stored) revoked();
  const snapshot = sha256(stored.clock);
  const stale =
    !!sources &&
    (sources.snapshot !== snapshot ||
      (!!reads && sha256(stored.documentReads ?? '') !== reads.revision) ||
      (!!sources.delegation?.directory &&
        (await directoryChanged(
          { db, userId: row.userId, workspaceId: row.workspaceId },
          row.agentId,
          sources.delegation,
        ))) ||
      (!!sources.projectedModel &&
        (sources.projectedModel[0] !== plan.route?.provider ||
          sources.projectedModel[1] !== plan.route?.model)) ||
      (!!sources.deviceDirectory &&
        (!stored.directoryRevision ||
          sha256(stored.directoryRevision) !== sources.deviceDirectory.revision)));
  // A turn the engine started by itself reads its history at its first claim.
  const unread = !!sources && !history && !plan.delegatedCall && !state.external;
  return {
    plan,
    sources,
    snapshot,
    clock: stored.clock,
    changed: stale || unread,
    /** Only the history is missing: every grant still stands. */
    unread: unread && !stale,
  };
}

export async function readCurrentPlanBundle(turn: LockedTurn) {
  const bundle = await readPlanBundle(turn);
  if (bundle.changed) throw new PlanChanged();
  return bundle;
}

export async function readCurrentPlan(turn: LockedTurn) {
  return (await readCurrentPlanBundle(turn)).plan;
}

export async function readCommands({ db, row, state }: LockedTurn, lastApplied: bigint) {
  if (lastApplied > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  const commands: Command[] = [];
  let seq = lastApplied > 1n ? lastApplied : 1n;
  const end = BigInt(state.acceptedSeq);
  while (seq < end) {
    const page = await connection(db).dispatch.inspect({
      turnId: row.id,
      afterSeq: seq,
      limit: Number(end - seq > 64n ? 64n : end - seq),
    });
    if (!page.commands.length) fenced();
    for (const item of page.commands) {
      if (item.seq !== seq + 1n || item.seq > end) fenced();
      commands.push(item);
      seq = item.seq;
    }
  }
  return commands;
}

/** Edits made while a turn runs do not reach it, but there is nothing left to
 * answer once the message it answers has been deleted. */
export const assertCanAnswer = (turn: LockedTurn) =>
  assertStillAuthorized(turn, turn.row.appContext?.sourceMessageId);

export async function assertStillAuthorized(
  { db, row, state }: LockedTurn,
  sourceMessageId?: string,
) {
  if (!matchesSource(row) || !row.agentId || !row.topicId) revoked();
  if (state.child && !row.threadId) revoked();
  const thread = row.threadId
    ? exists(
        db
          .select({ id: threads.id })
          .from(threads)
          .where(
            and(
              eq(threads.id, row.threadId),
              state.child
                ? childThreadScope(row, row.topicId, row.agentId)
                : visibleThread(row, row.topicId),
            ),
          ),
      )
    : undefined;
  const [binding] = await db
    .select({ id: topics.id, agentId: topics.agentId })
    .from(topics)
    .innerJoin(agents, state.child ? eq(agents.id, row.agentId) : eq(agents.id, topics.agentId))
    .where(
      and(
        eq(topics.id, row.topicId),
        thread,
        sourceMessageId
          ? exists(
              db
                .select({ id: messages.id })
                .from(messages)
                .where(
                  and(
                    eq(messages.id, sourceMessageId),
                    eq(messages.topicId, row.topicId),
                    notTrashed(messages.isDeleted),
                  ),
                ),
            )
          : undefined,
        eq(agents.id, row.agentId),
        senderScope(db, row, state.agentShare?.visitorUserId, row.appContext?.channelBinding),
        notTrashed(agents.isDeleted),
        notTrashed(topics.isDeleted),
        row.workspaceId
          ? and(eq(agents.workspaceId, row.workspaceId), eq(topics.workspaceId, row.workspaceId))
          : and(
              eq(agents.userId, row.userId),
              eq(topics.userId, row.userId),
              isNull(agents.workspaceId),
              isNull(topics.workspaceId),
            ),
      ),
    );
  if (!binding) revoked();
  if (state.child && state.billingAgentId && state.billingAgentId !== binding.agentId) revoked();
  if (
    state.webhookWake &&
    !(await currentWebhook(db, { ...row, agentId: row.agentId }, state.webhookWake))
  )
    revoked();
  if (state.agentShare) {
    if (state.agentShare.agentId !== row.agentId) revoked();
    const [share] = await db
      .select({ id: agentShares.id })
      .from(agentShares)
      .where(
        and(
          eq(agentShares.id, state.agentShare.shareId),
          eq(agentShares.agentId, row.agentId),
          eq(agentShares.visibility, 'link'),
        ),
      );
    if (!share) revoked();
  }
  if (!row.workspaceId) return;
  try {
    if (state.child && binding.agentId && binding.agentId !== row.agentId) {
      await assertCanUseWorkspaceAgent({
        db,
        userId: row.userId,
        workspaceId: row.workspaceId,
        groupId: row.chatGroupId,
        agentId: binding.agentId,
      });
    }
    await assertCanUseWorkspaceAgent({
      db,
      userId: row.userId,
      workspaceId: row.workspaceId,
      groupId: row.chatGroupId,
      agentId: row.agentId,
    });
  } catch (error) {
    // A database outage blocks access but does not revoke the grant.
    if (
      error instanceof TRPCError &&
      ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code)
    )
      revoked();
    throw error;
  }
}
