import { Code, ConnectError } from '@connectrpc/connect';
import { type LoopViewSnapshot, loopViewSnapshotSchema } from '@lobechat/types';
import { and, desc, eq, exists, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import { commands } from '@/database/models/agentTurn/commands';
import { interactions as sessions } from '@/database/models/agentTurn/interactions';
import { actionKey, toolRequests } from '@/database/models/agentTurn/toolRequests';
import { agentLoopOutbox, agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/loopBranch';
import { withoutLoopShare } from '@/database/utils/operationSource';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { assertOperationVisibleToCaller } from '@/server/routers/lambda/_helpers/operationReadGuard';
import {
  assertCanControlOperation,
  assertCanUseAgentRunConversation,
} from '@/server/routers/lambda/aiAgent/guards';

import { asAction, loadStoredActions, projectAction } from './actionState';
import { pendingCodeCalls } from './code/ledger';
import { viewService } from './delivery';
import { deviceSkill } from './deviceSkill';
import { externalHead } from './external/terminal';
import { projectedContext as context, readParkedView } from './parkedView';
import { type LockedTurn, revoked, type Scope } from './state';
import { assertStillAuthorized, readPlanBundle, readTurn } from './transaction';
import { grantableDeviceTool } from './workspaceDevice';

/** Membership is checked for the caller and the owner of the operation.
 * A workspace observer does not inherit access to private runtime material. */
export async function authorizeProjection(turn: LockedTurn, caller: Scope, write = false) {
  const { row, db } = turn;
  // Visitor operations use the share entry point. The creator and workspace
  // members have no implicit right to observe or control a visitor's run.
  if (turn.state.agentShare) revoked();
  if ((caller.workspaceId ?? null) !== row.workspaceId) revoked();
  const input = { db, operationId: row.id, userId: caller.userId, workspaceId: caller.workspaceId };
  if (write) await assertCanControlOperation({ ...input, requireKnownOperation: true });
  else await assertOperationVisibleToCaller(input);
  await assertCanUseAgentRunConversation({ ...input, topicId: row.topicId });
  await assertStillAuthorized(turn);
  return row.userId === caller.userId ? 'owner' : 'workspace';
}

/** Non-blocking approvals can outlive both the original turn and the next
 * foreground send. Resolve the current owner before exposing any arguments. */
async function ownerActions(turn: LockedTurn) {
  const rows = await loadStoredActions(turn, true);
  const stored = rows.map(({ action, receipt }) => asAction(action, receipt));
  const actions = stored.map(projectAction);
  if (actions.some((action) => action.executor === 'device')) {
    const { plan, sources, changed } = await readPlanBundle(turn);
    const directory = sources?.deviceDirectory;
    if (!changed && directory)
      for (const [index, action] of actions.entries()) {
        const definition = plan.tools.find((item) => item.name === action.name);
        if (
          action.executor === 'device' &&
          action.target === directory.deviceId &&
          definition &&
          (grantableDeviceTool(definition) || deviceSkill(definition)) &&
          definition.version === stored[index].proposal?.definitionVersion
        ) {
          action.workingDirectory = directory.path ?? null;
          const resourceVersion = rows[index].action.resourceVersion;
          if (resourceVersion) action.resourceVersion = resourceVersion;
        }
      }
  }
  const claimed = actions
    .filter((a) => a.status === 'claimed' && ['mcp', 'plugin', 'code'].includes(a.executor))
    .map((a) => a.actionId);
  if (!claimed.length) return actions;
  const requests = await turn.db
    .select({
      actionId: sessions.actionId,
      kind: sessions.kind,
      round: sessions.round,
      version: sessions.version,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.deploymentId, turn.state.deploymentId),
        eq(sessions.phase, 'input'),
        gt(sessions.deadline, new Date()),
        inArray(sessions.key, claimed.map(actionKey)),
      ),
    );
  for (const request of requests) {
    const action = actions.find((item) => item.actionId === request.actionId);
    if (action && request.kind === 'mcp') {
      action.inputRequired = true;
      action.inputRound = request.round;
      action.inputVersion = request.version;
    }
  }
  const code = actions.filter((action) =>
    requests.some((req) => req.actionId === action.actionId && req.kind === 'code'),
  );
  if (code.length) actions.push(...(await pendingCodeCalls(turn, code)));
  return actions;
}

export async function threadProjection(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  caller: Scope,
  topicId: string,
  threadId: string,
  expected?: string,
) {
  const head = await branchHead(db, caller, topicId, threadId);
  if (!head?.activeTurnId || (expected && expected !== head.activeTurnId)) return;
  const turn = await readTurn(db, deployment, head.activeTurnId);
  const { row, state } = turn;
  // A thread may finish, move to another generation or disappear before the
  // ticket request. Never substitute the Topic or a delegated child.
  if (
    !row.agentId ||
    row.topicId !== topicId ||
    row.threadId !== threadId ||
    state.child ||
    state.agentShare ||
    state.phase === 'committed' ||
    row.status !== 'idle' ||
    state.generation < head.generation ||
    state.branchId !== head.id
  )
    return;
  const scope = await authorizeProjection(turn, caller);
  return {
    scope,
    marker: {
      engine: 'go-v1' as const,
      agentId: row.agentId,
      topicId,
      threadId,
      operationId: row.id,
      turnId: row.id,
      assistantMessageId: state.assistantMessageId,
      generation: state.generation,
      scope: row.appContext?.scope ?? 'thread',
      heteroType: state.external?.agentType ?? null,
      startedAt: (row.startedAt ?? row.createdAt).toISOString(),
    },
  };
}

export async function pendingActions(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  caller: Scope,
  { topicId, threadId }: { topicId: string; threadId?: string },
) {
  const owners = await db
    .selectDistinct({ operationId: toolRequests.ownerTurn })
    .from(toolRequests)
    .innerJoin(agentOperations, eq(toolRequests.ownerTurn, agentOperations.id))
    .where(
      and(
        eq(agentOperations.topicId, topicId),
        threadId ? eq(agentOperations.threadId, threadId) : isNull(agentOperations.threadId),
        eq(agentOperations.userId, caller.userId),
        caller.workspaceId
          ? eq(agentOperations.workspaceId, caller.workspaceId)
          : isNull(agentOperations.workspaceId),
        sql`${agentOperations.metadata}->'loop'->>'deploymentId' = ${deployment.LOOP_DEPLOYMENT_ID}`,
        withoutLoopShare(),
        or(
          eq(toolRequests.status, 'pending'),
          and(eq(toolRequests.status, 'claimed'), inArray(toolRequests.executor, ['mcp', 'code'])),
        ),
        gt(toolRequests.deadline, new Date()),
      ),
    );
  const items = [];
  for (const { operationId } of owners) {
    const turn = await readTurn(db, deployment, operationId);
    if ((await authorizeProjection(turn, caller)) !== 'owner') revoked();
    if (turn.state.external) continue;
    for (const action of await ownerActions(turn)) {
      if (
        (action.status === 'pending' ||
          (action.status === 'claimed' && ['mcp', 'code'].includes(action.executor))) &&
        action.deadlineMs > Date.now()
      )
        items.push({ operationId, action });
    }
  }
  const active = threadId
    ? await threadProjection(db, deployment, caller, topicId, threadId)
    : undefined;
  return { items, ...(active && { runningOperation: active.marker }) };
}

export async function snapshot(
  turn: LockedTurn,
  deployment: LoopDeployment,
  caller: Scope,
): Promise<LoopViewSnapshot> {
  const scope = await authorizeProjection(turn, caller);
  const { row, state, db } = turn;
  const pendingActions = scope === 'owner' && !state.external ? await ownerActions(turn) : [];
  const base: LoopViewSnapshot = {
    operationId: row.id,
    turnId: row.id,
    epoch: state.epoch,
    generation: state.generation,
    scope,
    viewSeq: 0,
    historyRev: state.historyRev,
    messageId: state.assistantMessageId,
    ...(state.external && { heteroType: state.external.agentType }),
    text: '',
    status: state.phase === 'committed' ? row.status : state.phase,
    pendingActions,
    ...(scope === 'owner' && { context: context(state.contextJson), attemptId: state.attemptId }),
  };
  // Browser recovery can race successor admission. Commands are distinct
  // from tool actions, and only the owner may follow this private queue.
  if (scope === 'owner') {
    const admitted = isNotNull(commands.successorTurnId);
    const queued = await db
      .selectDistinctOn([admitted], { successor: commands.successorTurnId })
      .from(commands)
      .where(
        and(
          eq(commands.turnId, row.id),
          or(
            eq(commands.kind, 'followUp'),
            admitted,
            // A post-seal denial is a resolved input, never a queued follow-up.
            // A pending approval or receipt has its own durable wake.
            state.sealedSeq === undefined
              ? undefined
              : and(
                  gt(commands.seq, state.sealedSeq),
                  exists(
                    db
                      .select({ id: agentLoopOutbox.id })
                      .from(agentLoopOutbox)
                      .where(
                        and(
                          eq(agentLoopOutbox.deploymentId, state.deploymentId),
                          eq(agentLoopOutbox.turnId, row.id),
                          eq(agentLoopOutbox.kind, 'followUp'),
                          eq(agentLoopOutbox.acceptedSeq, commands.seq),
                          isNull(agentLoopOutbox.ackAt),
                        ),
                      ),
                  ),
                ),
          ),
        ),
      )
      .orderBy(admitted, desc(commands.seq));
    base.pendingFollowUp = queued.some(({ successor }) => !successor);
    base.successorTurnId = queued.findLast(({ successor }) => !!successor)?.successor ?? undefined;
  }
  if (state.phase === 'committed' || state.external) {
    const external = state.external ? await externalHead(turn) : undefined;
    if (row.topicId) {
      const [tail] = await db
        .select({ content: messages.content, id: messages.id })
        .from(messages)
        .where(
          and(
            eq(
              messages.id,
              external?.assistantId ?? state.tailMessageId ?? state.assistantMessageId,
            ),
            eq(messages.topicId, row.topicId),
            eq(messages.role, 'assistant'),
            notTrashed(messages.isDeleted),
          ),
        );
      if (tail) {
        base.text = tail.content ?? '';
        base.messageId = tail.id;
      }
    }
    return loopViewSnapshotSchema.parse(base);
  }
  if (state.phase === 'parked')
    return loopViewSnapshotSchema.parse(await readParkedView(turn, base));
  const live = await viewService(deployment)
    .getSnapshot({
      operationId: row.id,
      workerId: state.checkpointStoreId ? state.workerId : undefined,
      userId: caller.userId,
      workspaceId: row.workspaceId ?? '',
      scope,
      epoch: BigInt(state.epoch),
      generation: BigInt(state.generation),
      historyRev: BigInt(state.historyRev),
    })
    .catch(() => undefined);
  if (
    live &&
    !live.invalidated &&
    live.operationId === row.id &&
    live.scope === scope &&
    live.epoch === BigInt(state.epoch) &&
    live.generation === BigInt(state.generation) &&
    live.historyRev === BigInt(state.historyRev) &&
    live.viewSeq <= BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    // A remote observation can cross a lease transfer or revocation.
    // Recheck the scope and authoritative revision after the reply.
    const current = await readTurn(db, deployment, row.id);
    if ((await authorizeProjection(current, caller)) !== scope) revoked();
    if (
      current.state.historyRev !== state.historyRev ||
      current.state.epoch !== state.epoch ||
      current.state.generation !== state.generation ||
      current.state.workerId !== state.workerId
    ) {
      throw new ConnectError('Live view changed', Code.Aborted);
    }
    base.viewSeq = Number(live.viewSeq);
    base.status = live.status || base.status;
    if (scope === 'owner') {
      base.text = live.text;
      if (live.messageId) base.messageId = live.messageId;
      base.attemptId = live.attemptId || base.attemptId;
      base.context = context(live.contextJson) ?? base.context;
    }
  }
  return loopViewSnapshotSchema.parse(base);
}
