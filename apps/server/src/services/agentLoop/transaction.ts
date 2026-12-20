import { Code, ConnectError } from '@connectrpc/connect';
import { TRPCError } from '@trpc/server';
import { and, eq, exists, gt, isNull, sql } from 'drizzle-orm';

import {
  agentLoopInbox,
  agentLoopPlans,
  agentOperations,
  agents,
  agentShares,
  threads,
  topics,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';

import { directoryChanged } from './agentDirectory';
import { childThreadScope } from './childThread';
import { directoryStamp } from './deviceDirectory';
import { planProjection } from './planProjection';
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
      sourceDeletedAt: agentOperations.sourceDeletedAt,
      startedAt: agentOperations.startedAt,
      status: agentOperations.status,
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
  return { db, row, state };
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

export async function writeState(turn: LockedTurn, state: LoopState) {
  const { db, row } = turn;
  await db
    .update(agentOperations)
    .set({ metadata: { ...row.metadata, loop: state }, updatedAt: new Date() })
    .where(eq(agentOperations.id, row.id));
  turn.state = state;
}

export async function readPlan(turn: LockedTurn) {
  const { db, row } = turn;
  const body = planProjection(turn);
  const [stored] = await db
    .select(body.fields)
    .from(agentLoopPlans)
    .where(eq(agentLoopPlans.turnId, row.id));
  return body.read(stored);
}

/** The stamp and persisted inputs share one statement snapshot. Only a dirty
 * stamp requires reconstructing the discovery context. */
export async function readPlanBundle(turn: LockedTurn) {
  const { db, row, state } = turn;
  const body = planProjection(turn);
  if (!row.agentId) revoked();
  const directory = sql`${agentLoopPlans.hostSources}->'deviceDirectory'`;
  const stamp = directoryStamp(
    row.topicId,
    row.workspaceId,
    sql`${directory}->>'ownerId'`,
    sql`${directory}->>'deviceId'`,
  );
  const [stored] = await db
    .select({
      ...body.fields,
      sources: agentLoopPlans.hostSources,
      directoryRevision: sql<
        string | null
      >`case when jsonb_exists(${agentLoopPlans.hostSources}, 'deviceDirectory') then ${stamp} end`,
      clock: sourceClock(row.userId, row.agentId, row.workspaceId, state.agentShare?.shareId),
    })
    .from(agentLoopPlans)
    .where(eq(agentLoopPlans.turnId, row.id));
  const plan = body.read(stored);
  const sources = stored.sources ? hostSources.parse(stored.sources) : undefined;
  const snapshot = sha256(stored.clock);
  return {
    plan,
    sources,
    snapshot,
    clock: stored.clock,
    changed:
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
            sha256(stored.directoryRevision) !== sources.deviceDirectory.revision))),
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

export async function readCommands({ db, row }: LockedTurn, lastApplied: bigint) {
  if (lastApplied > BigInt(Number.MAX_SAFE_INTEGER)) invalid();
  const inbox = await db
    .select({ command: agentLoopInbox.command })
    .from(agentLoopInbox)
    .where(
      and(
        eq(agentLoopInbox.turnId, row.id),
        gt(agentLoopInbox.seq, Math.max(1, Number(lastApplied))),
      ),
    )
    .orderBy(agentLoopInbox.seq);
  return inbox.map(({ command }) => decode(CommandSchema, command));
}

export async function assertStillAuthorized({ db, row, state }: LockedTurn) {
  if (row.sourceDeletedAt || !row.agentId || !row.topicId) revoked();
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
        state.agentShare
          ? eq(topics.senderId, state.agentShare.visitorUserId)
          : isNull(topics.senderId),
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
