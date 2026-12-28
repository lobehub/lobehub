import { isHeterogeneousAgentModelId } from '@lobechat/const';
import {
  applicableAgentDeviceOverride,
  type ConversationContext,
  resolveAgentAgencyConfig,
} from '@lobechat/types';

import {
  ensureAgentManagementAccess,
  getRuntimeCanManageAgent,
} from '@/helpers/agentManagementAccess';
import {
  applyTopicDeviceBinding,
  getTopicBoundDeviceId,
  resolveWorkspaceScoped,
} from '@/helpers/executionTarget';
import { getGatewayServerConfig } from '@/helpers/gatewayMode';
import { hasGoEngine, isGoOperation } from '@/helpers/topicHarness';
import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { dbMessageSelectors } from '@/store/chat/slices/message/selectors';
import { type ChatStore } from '@/store/chat/store';
import { getElectronStoreState } from '@/store/electron';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { selectRuntimeType } from '../dispatch/agentDispatcher';
import { findUnlistedGoTopic, resolveSendHarness } from './conversationLifecycle/sendHarness';

/**
 * Whether the run that asked can still be answered itself. A card can outlive
 * Go; then its answer resumes the conversation on the previous engine.
 */
export const canAnswerRun = (operationId: string | undefined): operationId is string =>
  !!operationId && (!isGoOperation(operationId) || hasGoEngine(getGatewayServerConfig()));

/** A persisted server source survives reloads and changes to the agent's execution target. */
export const shouldUseGatewayResume = async (
  context: ConversationContext,
  toolMessageIds: string[],
  get: () => ChatStore,
): Promise<boolean> => {
  const interventions = toolMessageIds.map(
    (id) => dbMessageSelectors.getDbMessageById(id)(get())?.pluginIntervention,
  );
  if (
    interventions.some(
      (source) =>
        source?.runtimeType === 'server' && canAnswerRun(source.operationId) && !!source.batchId,
    )
  )
    return true;
  if (
    interventions.length > 0 &&
    interventions.every((source) => source?.runtimeType === 'client')
  ) {
    // A completed legacy run may have left a client intervention marker. It
    // does not authorize a new local execution after a topic was upgraded.
    return resolveSendHarness(get, context).go || !!(await findUnlistedGoTopic(get, context));
  }

  return shouldUseConfiguredGatewayResume(context, get);
};

/** The legacy route applies when this deployment does not handle the persisted source. */
export const shouldUseConfiguredGatewayResume = async (
  context: ConversationContext,
  get: () => ChatStore,
): Promise<boolean> => {
  // A share run only ever executes on the server through the share gateway;
  // the visitor has no local runtime nor access to the owner's agent config.
  if (context.agentShareId) return true;

  const agentId = context.agentId;
  if (!agentId) return false;

  const target = resolveSendHarness(get, context);
  if (target.go) return true;
  const agentState = getAgentStoreState();
  const agentConfig = agentSelectors.getAgentConfigById(agentId)(agentState);
  const agent = agentByIdSelectors.getAgentById(agentId)(agentState);
  const currentUserId = userProfileSelectors.userId(useUserStore.getState());
  await ensureAgentManagementAccess({
    agentId,
    agentUserId: agent?.userId,
    currentUserId,
    visibility: agent?.visibility,
    workspaceId: agent?.workspaceId,
  });
  const canManage = getRuntimeCanManageAgent({
    agentId,
    agentUserId: agent?.userId,
    currentUserId,
  });
  const usesWorkspaceMemberSelection =
    !!agent?.workspaceId && agent.visibility !== 'private' && !canManage;
  const deviceOverride = agent?.workspaceId
    ? applicableAgentDeviceOverride(
        useUserStore.getState().workspaceUserPreference.agentDeviceOverrides?.[agentId],
        { ...agent, selectionPolicy: agentConfig?.agencyConfig?.executionTargetSelectionPolicy },
      )
    : undefined;
  // Same topic machine binding as sendMessage, so the resume takes the path
  // the paused run was dispatched on.
  const { agencyConfig, workspaceScoped } = applyTopicDeviceBinding(
    {
      agencyConfig: resolveAgentAgencyConfig(agentConfig?.agencyConfig, deviceOverride, {
        canManage,
        visibility: agent?.visibility,
        workspaceId: agent?.workspaceId,
      }),
      workspaceScoped: resolveWorkspaceScoped(usesWorkspaceMemberSelection, deviceOverride),
    },
    getTopicBoundDeviceId(target.boundTopic, agentId),
    getElectronStoreState().gatewayDeviceInfo?.deviceId,
  );
  const isGatewayMode = get().isGatewayModeEnabled(agentId, context.topicId);
  const heterogeneousProvider =
    agencyConfig?.heterogeneousProvider ??
    (!isGatewayMode && isHeterogeneousAgentModelId(agentConfig?.model)
      ? { type: agentConfig.model }
      : undefined);

  const runtimeType = selectRuntimeType({
    boundDeviceId: agencyConfig?.boundDeviceId,
    executionTarget: agencyConfig?.executionTarget,
    heterogeneousProvider,
    isGatewayMode,
    isWorkspaceAgent: !!agent?.workspaceId,
    workspaceScoped,
  });
  return (
    runtimeType === 'gateway' ||
    (runtimeType === 'client' && !!(await findUnlistedGoTopic(get, context)))
  );
};
