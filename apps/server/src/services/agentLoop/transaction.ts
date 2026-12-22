import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { and, eq, exists, gt, isNull, sql } from 'drizzle-orm';

import { launchData, startInput } from '@/database/models/agentTurn/authorization';
import { commands, commandWindow } from '@/database/models/agentTurn/commands';
import { toolResults } from '@/database/models/agentTurn/toolRequests';
import {
  agentOperations,
  agents,
  agentShares,
  asyncTasks,
  threads,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { matchesSource } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { directoryChanged } from './agentDirectory';
import { senderScope } from './channelBinding';
import { childThreadScope } from './childThread';
import {
  type Change,
  confirmControl,
  publishCommitted,
  publishControl,
  stage,
} from './controlReceipt';
import { directoryStamp } from './deviceDirectory';
import { planProjection } from './planProjection';
import { rebuild } from './rebuild';
import { retireSnapshots } from './snapshotRegistry';
import { hostSources, PlanChanged, sourceClock } from './sources';
import {
  decode,
  invalid,
  type LockedTurn,
  type LoopState,
  loopState,
  revoked,
  sha256,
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
    })
    .from(agentOperations)
    .where(
      and(
        eq(agentOperations.id, turnId),
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${deployment.LOOP_DEPLOYMENT_ID}`,
      ),
    );
  const [row] = await (lock ? query.for('update') : query);
  const state = row && loopState(row, deployment.LOOP_DEPLOYMENT_ID);
  if (!state) throw new ConnectError('Turn not found', Code.NotFound);
  return { db, row, state, deployment };
}

export function withLockedTurn<T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  callback: (turn: LockedTurn) => Promise<T>,
) {
  return db.transaction(async (tx) =>
    callback(await readTurn(tx as unknown as LobeChatDatabase, deployment, turnId, true)),
  );
}

class ChangedPredecessor extends Error {}

/** Prepare outside the DB transaction. A loser of the head CAS retries only
 * its read and preparation. It never re-enters an effectful callback. */
export async function controlledTurn<T>(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  mutation: Change,
  callback: (turn: LockedTurn) => Promise<T>,
  authorize?: (turn: LockedTurn) => Promise<unknown>,
  // A Cloud quota stop serializes the business commit with the live hold.
  // No worker or Redis I/O runs while the subscription is locked.
  serialize: NoInfer<(commit: () => Promise<T>) => Promise<T>> = (commit) => commit(),
) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await readTurn(db, deployment, turnId);
    const previous = snapshot.state.control;
    if (!previous) return serialize(() => withLockedTurn(db, deployment, turnId, callback));
    if (authorize) await authorize(snapshot);
    let candidate;
    try {
      candidate = await stage(deployment, snapshot.row, turnId, mutation, previous);
    } catch (error) {
      if (!(error instanceof ConnectError) || error.code !== Code.Aborted) throw error;
      await publishControl(db, deployment, turnId, previous.ref);
      continue;
    }
    let publish: string | undefined;
    try {
      const result = await serialize(() =>
        withLockedTurn(db, deployment, turnId, async (turn) => {
          const before = turn.state;
          if (before.control?.ref !== previous.ref) throw new ChangedPredecessor();
          const value = await callback(turn);
          if (turn.controlChanged || turn.state !== before) {
            const receipt = await confirmControl(turn.db, turnId, turn.state, candidate);
            publish = receipt.head.ref;
          }
          return value;
        }),
      );
      await publishCommitted(db, deployment, turnId, publish);
      return result;
    } catch (error) {
      if (!(error instanceof ChangedPredecessor)) throw error;
    }
  }
  throw new ConnectError('Concurrent control update', Code.Aborted);
}

export async function writeState(turn: LockedTurn, state: LoopState, toolCalls = 0) {
  const { db, row } = turn;
  await db
    .update(agentOperations)
    .set({
      toolCalls: toolCalls ? sql`coalesce(${agentOperations.toolCalls},0)+${toolCalls}` : undefined,
      metadata: sql`jsonb_set(coalesce(${agentOperations.metadata},'{}'::jsonb),'{loop}',${JSON.stringify(state)}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(eq(agentOperations.id, row.id));
  if (
    state.checkpointStoreId &&
    state.phase !== turn.state.phase &&
    (state.phase === 'parked' || state.phase === 'committed')
  )
    await retireSnapshots(db, row.id, state.deploymentId);
  turn.state = state;
}

export async function readPlan(turn: LockedTurn) {
  return (await readPlanBundle(turn)).plan;
}

/** The stamp and persisted inputs share one statement snapshot. Only a dirty
 * stamp requires reconstructing the discovery context. */
export async function readPlanBundle(turn: LockedTurn) {
  const { db, row, state } = turn;
  const body = planProjection(turn);
  if (!row.agentId) revoked();
  const directory = sql`${launchData.hostSources}->'deviceDirectory'`;
  const stamp = directoryStamp(
    row.topicId,
    row.workspaceId,
    sql`${directory}->>'ownerId'`,
    sql`${directory}->>'deviceId'`,
  );
  const [stored] = await db
    .select({
      ...body.fields,
      sources: launchData.hostSources,
      directoryRevision: sql<
        string | null
      >`case when jsonb_exists(${launchData.hostSources}, 'deviceDirectory') then ${stamp} end`,
      clock: sourceClock(
        row.userId,
        row.agentId,
        row.workspaceId,
        state.agentShare?.shareId,
        row.chatGroupId,
        row.topicId,
      ),
    })
    .from(asyncTasks)
    .where(startInput(row.id));
  let plan = body.read(stored);
  const sources = stored.sources ? hostSources.parse(stored.sources) : undefined;
  const snapshot = sha256(stored.clock);
  let changed =
    !!sources &&
    (sources.snapshot !== snapshot ||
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
  if (!changed && sources && body.cold(stored) && !state.accessRevoked) {
    const compiled = await rebuild(turn, plan, sources, stored.clock);
    if (!compiled) changed = true;
    else {
      body.compiled(stored, compiled);
      plan = compiled;
    }
  }
  return { plan, sources, snapshot, clock: stored.clock, changed };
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
  const after = Math.max(1, Number(lastApplied));
  if (after >= state.acceptedSeq) return [];
  const expected = state.acceptedSeq - after;
  const window = commandWindow(row.id, after + 1, state.acceptedSeq);
  const read = (where: ReturnType<typeof commandWindow>) =>
    db
      .select({
        seq: commands.seq,
        command: commands.command,
        receipt: toolResults.receipt,
        actionId: toolResults.actionId,
      })
      .from(commands)
      .leftJoin(toolResults, eq(toolResults.id, commands.resultKey))
      .where(where ?? and(eq(commands.turnId, row.id), gt(commands.seq, after)))
      .orderBy(commands.seq);
  let inbox = await read(window);
  // Read through older receipts (whose parent was the tool key) on a miss.
  // Neither a stale cache nor a missing PG row may silently skip a decision.
  if (window && inbox.length !== expected) inbox = await read(undefined);
  if (inbox.length !== expected) invalid();
  return inbox.map(({ command, receipt, actionId, seq }, index) => {
    const value = decode(CommandSchema, command);
    if (seq !== after + index + 1 || value.seq !== BigInt(seq)) invalid();
    if (value.kind === 'receipt') {
      if (!value.action?.proposal || !receipt || value.action.proposal.actionId !== actionId)
        invalid();
      value.action.receipt = decode(ReceiptSchema, receipt);
    }
    return value;
  });
}

export async function assertStillAuthorized({ db, row, state }: LockedTurn) {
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
