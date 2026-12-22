import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { RequestTrigger } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { eq } from 'drizzle-orm';

import { topics } from '@/database/schemas';
import { idGenerator } from '@/database/utils/idGenerator';
import { branchHead } from '@/database/utils/loopBranch';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { resolveDeviceAccessPolicy } from '../aiAgent/deviceAccessPolicy';
import { createUserTurnAnchor } from '../aiAgent/pipeline/resolveUserMessageParentId';
import { pickTopicModelPin, type resolveRunStartingModel } from '../aiAgent/pipeline/topicModelPin';
import { hasPendingTopicMove } from '../aiAgent/pipeline/topicProject';
import { initialTurnDevice, pinnedTurnDevice } from '../aiAgent/pipeline/turnSetup';
import type { InternalExecAgentParams } from '../aiAgent/types';
import type { Acceptance } from './accept';
import { verifyFiles } from './attachments';
import type { negotiate } from './capabilities';
import { type PlanDeps, prepareNativePlan } from './plan';

type Start = Awaited<ReturnType<typeof resolveRunStartingModel>>;

function changed(): never {
  throw new TRPCError({
    code: 'CONFLICT',
    message: 'Conversation changed during admission. Retry the command.',
  });
}

function projectBound(topic: Start['topic']) {
  return !!(
    topic?.projectWorkingDirectoryId ||
    topic?.projectId ||
    hasPendingTopicMove(topic?.metadata)
  );
}

/** The request digest has already been computed, so a retry can safely omit
 * optimistic IDs again. Do not mint a second set inside the transaction. */
export async function previewAdmission(
  scope: PlanDeps,
  input: Acceptance,
  params: InternalExecAgentParams,
  initial: Start,
  deployment: LoopDeployment,
  profile: Awaited<ReturnType<typeof negotiate>>,
) {
  const { db, userId, workspaceId } = scope;
  const { agentConfig, resolvedAgentId } = input;
  const { appContext, clientIds, trigger } = params;
  const { model, provider, topic } = initial;
  // These paths need the actual thread, visitor lock, reserved sender or
  // project placement to choose the right discovery scope.
  if (
    !model ||
    !provider ||
    agentConfig.agencyConfig?.heterogeneousProvider ||
    isHeterogeneousAgentModelId(model) ||
    params.reservedOperationId ||
    params.shareGate ||
    params.loopSource ||
    params.resume ||
    params.legacySteerDelivery ||
    input.operationTaskId ||
    appContext?.threadId ||
    appContext?.newThread ||
    appContext?.projectId ||
    appContext?.projectWorkingDirectoryId ||
    projectBound(topic) ||
    params.agentSender ||
    params.sourceOperationId ||
    params.createdThreadId ||
    params.parentMessageId ||
    (trigger !== RequestTrigger.Chat && trigger !== RequestTrigger.Cli)
  )
    return;

  const topicId = appContext?.topicId ?? clientIds?.topicId ?? idGenerator('topics');
  if (appContext?.topicId) {
    if (
      !topic ||
      topic.id !== topicId ||
      topic.agentId !== resolvedAgentId ||
      topic.senderId ||
      topic.metadata?.runningOperation ||
      (workspaceId
        ? topic.workspaceId !== workspaceId
        : topic.userId !== userId || topic.workspaceId)
    )
      changed();
  } else if (clientIds?.topicId) {
    const [collision] = await db
      .select({ id: topics.id })
      .from(topics)
      .where(eq(topics.id, topicId));
    if (collision) changed();
  }
  await verifyFiles(db, { userId, workspaceId }, params.fileIds);

  const previous = topic ? await branchHead(db, scope, topicId) : null;
  const historyRev = previous?.historyRev ?? 0;
  if (
    previous === undefined ||
    previous?.activeTurnId ||
    (params.historyRev !== undefined && params.historyRev !== historyRev)
  )
    changed();
  const ids = {
    ...clientIds,
    topicId,
    userMessageId: clientIds?.userMessageId ?? idGenerator('messages', 18),
    assistantMessageId: clientIds?.assistantMessageId ?? idGenerator('messages', 18),
  };
  const target = initialTurnDevice(workspaceId, agentConfig, params.deviceId, params.requireDevice);
  const pinned = pinnedTurnDevice(
    topic,
    pickTopicModelPin(topic, resolvedAgentId).canUseTopicPin,
    agentConfig,
    params.deviceId,
    target.isFixedExecutionTargetSelection,
  );
  const policy = resolveDeviceAccessPolicy({ botContext: params.botContext });
  const anchor = topic
    ? createUserTurnAnchor(scope.messageModel, {
        allowShareVisitor: false,
        clientParentId: clientIds?.userMessageParentId,
        groupId: appContext?.groupId ?? undefined,
        sessionId: appContext?.sessionId,
        threadId: null,
        topicId,
      })
    : undefined;
  const priorHeadId = await anchor?.resolveParentId();
  const plan = await prepareNativePlan(
    scope,
    params,
    input,
    {
      ...ids,
      model,
      provider,
      priorHeadId,
      priorMessages: anchor?.getPriorMessages(),
      canUseDevice: policy.canUseDevice,
      deviceAccessReason: policy.reason,
      isFixedDeviceTarget: target.isFixedDeviceTarget,
      effectiveRequestedDeviceId: pinned ?? target.effectiveRequestedDeviceId,
      topicBoundDeviceId: pinned ?? target.topicBoundDeviceId,
      requestTriggerMetadata: { trigger },
    },
    deployment,
    profile.supported,
    profile.gateway,
  );
  return {
    ids,
    historyRev,
    plan,
    verify(start: Start) {
      if (projectBound(start.topic) || start.topic?.id !== topic?.id) changed();
    },
  };
}
