import { Code, ConnectError } from '@connectrpc/connect';
import { isHeterogeneousAgentModelId, LOADING_FLAT } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { TopicModel } from '@/database/models/topic';
import { messages, messagesFiles } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/loopBranch';
import { notTrashed } from '@/database/utils/softDelete';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { resolveDeviceAccessPolicy } from '../aiAgent/deviceAccessPolicy';
import { resolveRunSlotPolicy } from '../aiAgent/pipeline/runSlot';
import { pickTopicModelPin } from '../aiAgent/pipeline/topicModelPin';
import { initialTurnDevice, pinnedTurnDevice } from '../aiAgent/pipeline/turnSetup';
import { verifyFiles } from './attachments';
import { negotiate, requireFeatures } from './capabilities';
import { hostTurnId } from './identity';
import { defaultTimeLimitMs, matchLaunchSource } from './launchSource';
import { buildPlan, type PlanTurn, setSignalCapture, storePlan } from './plan';
import { findLaunch, UnrecoverableLaunchError } from './planProjection';
import { resolvePlanScope } from './rebuild';
import { version } from './sources';
import type { LockedTurn } from './state';
import { setTraceDestination } from './traceDestination';
import { assertStillAuthorized, withLockedTurn } from './transaction';

export { UnrecoverableLaunchError } from './planProjection';

const selection = z.object({
  selectedSkillIds: z.array(z.string()).optional(),
  selectedToolIds: z.array(z.string()).optional(),
});

function unavailable(reason: string): never {
  throw new UnrecoverableLaunchError(reason);
}

async function originalRequest({ db, row, state }: LockedTurn) {
  const { agentId, topicId, model, provider, threadId, chatGroupId, workspaceId } = row;
  const userMessageId = row.appContext?.sourceMessageId;
  const { assistantMessageId, sourceDigest } = state;
  if (
    !agentId ||
    !topicId ||
    !model ||
    !provider ||
    !userMessageId ||
    !sourceDigest ||
    row.taskId ||
    row.appContext?.channelBinding ||
    state.agentShare ||
    state.webhookWake ||
    state.hasHooks ||
    state.child ||
    state.originActionId ||
    state.external ||
    state.stopRequested ||
    state.attemptId ||
    state.acceptedSeq !== 1 ||
    state.accessRevoked
  )
    unavailable('Missing or non-reconstructible original request');
  const pair = await db
    .select({
      id: messages.id,
      parentId: messages.parentId,
      role: messages.role,
      content: messages.content,
      metadata: messages.metadata,
      model: messages.model,
      provider: messages.provider,
    })
    .from(messages)
    .where(
      and(
        inArray(messages.id, [assistantMessageId, userMessageId]),
        eq(messages.userId, row.userId),
        eq(messages.topicId, topicId),
        eq(messages.agentId, agentId),
        notTrashed(messages.isDeleted),
        workspaceId ? eq(messages.workspaceId, workspaceId) : isNull(messages.workspaceId),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
        chatGroupId ? eq(messages.groupId, chatGroupId) : isNull(messages.groupId),
      ),
    );
  const user = pair.find((message) => message.id === userMessageId);
  const answer = pair.find((message) => message.id === assistantMessageId);
  const ids = selection.safeParse(user?.metadata);
  if (
    user?.role !== 'user' ||
    user.content === null ||
    !ids.success ||
    answer?.role !== 'assistant' ||
    answer.parentId !== userMessageId ||
    !z.object({ operationId: z.literal(row.id) }).safeParse(answer.metadata).success ||
    answer.content !== LOADING_FLAT ||
    answer.provider !== provider ||
    answer.model !== model
  )
    unavailable('Original source or assistant placeholder changed');
  const files = await db
    .select({ id: messagesFiles.fileId })
    .from(messagesFiles)
    .where(eq(messagesFiles.messageId, userMessageId))
    .orderBy(messagesFiles.fileId);
  const fileIds = files.map((file) => file.id);
  const source = {
    userMessageId,
    assistantMessageId,
    topicId,
    model,
    provider,
    priorHeadId: user.parentId,
  };
  const request = matchLaunchSource(
    sourceDigest,
    {
      agentId,
      prompt: user.content,
      trigger: state.trigger,
      ...ids.data,
      fileIds: fileIds.length ? fileIds : undefined,
      appContext: { topicId, threadId: threadId ?? undefined, groupId: chatGroupId ?? undefined },
    },
    source,
  );
  if (!request) unavailable('Original request settings cannot be verified');
  await verifyFiles(db, row, request.fileIds);
  return { request, source };
}

async function compile(
  turn: LockedTurn,
  deployment: LoopDeployment,
  profile: Awaited<ReturnType<typeof negotiate>>,
) {
  const { state, row, db } = turn;
  if (
    !state.causeId ||
    hostTurnId(row, state.causeId) !== row.id ||
    !state.branchId ||
    state.epoch ||
    state.phase !== 'queued' ||
    row.status !== 'running'
  )
    unavailable('Operation has no unclaimed admission');
  const { request, source } = await originalRequest(turn);
  const { topicId } = source;
  const branch = await branchHead(db, row, topicId, row.threadId);
  if (
    !branch ||
    branch.id !== state.branchId ||
    branch.activeTurnId !== row.id ||
    branch.generation !== state.generation ||
    branch.historyRev !== state.historyRev
  )
    unavailable('Original branch changed');
  const { deps, input, agentId } = await resolvePlanScope(turn);
  const { agentConfig } = input;
  const topic = await new TopicModel(db, row.userId, deps.workspaceId).findById(topicId);
  if (
    !topic ||
    topic.metadata?.harness !== 'go-v1' ||
    topic.projectWorkingDirectoryId ||
    agentConfig.agencyConfig?.heterogeneousProvider ||
    isHeterogeneousAgentModelId(source.model)
  )
    unavailable('Original execution environment cannot be reconstructed');
  const target = initialTurnDevice(deps.workspaceId, agentConfig);
  const pinned = pinnedTurnDevice(
    topic,
    pickTopicModelPin(topic, agentId).canUseTopicPin,
    agentConfig,
    undefined,
    target.isFixedExecutionTargetSelection,
  );
  const policy = resolveDeviceAccessPolicy({});
  const facts: PlanTurn = {
    ...source,
    projectId: topic.projectId ?? undefined,
    requestTriggerMetadata: { trigger: state.trigger },
    canUseDevice: policy.canUseDevice,
    deviceAccessReason: policy.reason,
    isFixedDeviceTarget: target.isFixedDeviceTarget,
    effectiveRequestedDeviceId: pinned ?? target.effectiveRequestedDeviceId,
    topicBoundDeviceId: pinned ?? target.topicBoundDeviceId,
    priorMessages: source.priorHeadId
      ? await deps.messageModel.query({
          topicId,
          threadId: row.threadId ?? undefined,
          groupId: row.chatGroupId ?? undefined,
          skipWorks: true,
          viewModelPluginState: true,
        })
      : [],
  };
  const startedAt = row.startedAt ?? row.createdAt;
  const deadline = startedAt.getTime() + defaultTimeLimitMs;
  if (deadline <= Date.now()) unavailable('Original deadline expired');
  const { history, plan, sources } = await buildPlan(
    deps,
    request,
    input,
    facts,
    deployment,
    state.generation,
    state.causeId,
    profile.supported,
    undefined,
    profile.gateway,
  );
  plan.budget!.deadlineMs = BigInt(deadline);
  plan.gateway = profile.gateway;
  if (state.tracePolicy !== 'full' && plan.tracePolicy === 'full') {
    plan.tracePolicy = 'off';
    plan.features = plan.features.filter((feature) => feature !== 'trace.v1');
    plan.versions!.capabilities = version([plan.features, plan.route?.capabilities]);
  }
  setSignalCapture(plan, profile.supported, !!state.agentSignals);
  requireFeatures(profile.supported, plan.features);
  const slotMode = resolveRunSlotPolicy(request, { agentConfig, workspaceId: deps.workspaceId });
  turn.state = {
    ...state,
    activeAssistantId: state.assistantMessageId,
    originalMessageId: source.userMessageId,
    placeholderIteration: 1,
    gatewayRouteVersion: Number(profile.gateway.agentRouteVersion),
    historyCount: agentConfig.chatConfig?.enableHistoryCount
      ? agentConfig.chatConfig.historyCount
      : undefined,
    traceRef: setTraceDestination(plan, row, row.id, startedAt),
    tracePolicy: plan.tracePolicy === 'full' ? 'full' : 'off',
    slotMode,
    slotRenewedAtMs: slotMode === 'exempt' ? undefined : startedAt.getTime(),
  };
  await assertStillAuthorized(turn);
  await storePlan(db, row.id, state.branchId, plan, undefined, sources, turn, history);
  return plan;
}

// Only the operation admitted by PostgreSQL can be restarted. Serialize
// simultaneous scans, and recheck after waiting for a competing replica.
// No path here reserves a branch, creates a message, or acquires a fee.
export async function recoverLaunch(
  db: LobeChatDatabase,
  deployment: LoopDeployment,
  turnId: string,
  start: (turn: LockedTurn, plan: Plan) => Promise<void>,
) {
  const profile = await negotiate(deployment);
  try {
    const launch = await withLockedTurn(db, deployment, turnId, async (turn) => {
      const { state, runtime } = turn;
      if (runtime?.found || state.phase === 'committed' || state.startPending) return;
      await assertStillAuthorized(turn);
      const current = turn.headVersion ? await findLaunch(turn.db, turnId) : undefined;
      const plan = current?.plan ?? (await compile(turn, deployment, profile));
      return { plan, turn };
    });
    // A failed start keeps the launch, so the next attempt can send it again.
    if (launch) await start({ ...launch.turn, db }, launch.plan);
  } catch (error) {
    if (
      (error instanceof ConnectError &&
        error.code === Code.PermissionDenied &&
        error.rawMessage === 'REVOKED') ||
      (error instanceof TRPCError &&
        ['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'].includes(error.code))
    )
      unavailable('Original authorization is no longer valid');
    throw error;
  }
}
