import type { ConversationContext } from '@lobechat/types';

import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { selectRuntimeType } from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';

import { ensureEffectiveAgencyAccess, getEffectiveAgencyConfig } from './heteroRun';

/** Where a retry or continuation runs. */
export const generationTarget = async (context: ConversationContext) => {
  const { agentId, topicId } = context;
  await ensureEffectiveAgencyAccess(agentId);
  const chatState = useChatStore.getState();
  const topic = topicId ? topicSelectors.getTopicById(topicId)(chatState) : undefined;
  const { agencyConfig, isWorkspaceAgent, workspaceScoped } = getEffectiveAgencyConfig(
    agentId,
    topic,
  );
  const heterogeneousProvider = agencyConfig?.heterogeneousProvider;
  const runtimeType = selectRuntimeType({
    boundDeviceId: agencyConfig?.boundDeviceId,
    executionTarget: agencyConfig?.executionTarget,
    heterogeneousProvider,
    isGatewayMode: chatState.isGatewayModeEnabled(agentId),
    isWorkspaceAgent,
    workspaceScoped,
  });
  return { heterogeneousProvider, runtimeType, topic };
};
