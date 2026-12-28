import type { ConversationContext } from '@lobechat/types';

import { useChatStore } from '@/store/chat';
import { selectRuntimeType } from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import {
  findUnlistedGoTopic,
  resolveSendHarness,
} from '@/store/chat/slices/agentRun/actions/entries/conversationLifecycle/sendHarness';

import { ensureEffectiveAgencyAccess, getEffectiveAgencyConfig } from './heteroRun';

/** Where a retry or continuation runs. A local runner must never take over a Go topic. */
export const generationTarget = async (context: ConversationContext) => {
  const { agentId, topicId } = context;
  await ensureEffectiveAgencyAccess(agentId);
  const { go, boundTopic: topic } = resolveSendHarness(useChatStore.getState, context);
  const { agencyConfig, isWorkspaceAgent, workspaceScoped } = getEffectiveAgencyConfig(
    agentId,
    topic,
  );
  const heterogeneousProvider = agencyConfig?.heterogeneousProvider;
  if (go || context.agentShareId)
    return { heterogeneousProvider, runtimeType: 'gateway' as const, topic };
  const runtimeType = selectRuntimeType({
    boundDeviceId: agencyConfig?.boundDeviceId,
    executionTarget: agencyConfig?.executionTarget,
    heterogeneousProvider,
    isGatewayMode: useChatStore.getState().isGatewayModeEnabled(agentId, topicId),
    isWorkspaceAgent,
    workspaceScoped,
  });
  const unlisted =
    runtimeType === 'client'
      ? await findUnlistedGoTopic(useChatStore.getState, context)
      : undefined;
  if (unlisted) return { heterogeneousProvider, runtimeType: 'gateway' as const, topic: unlisted };
  return { heterogeneousProvider, runtimeType, topic };
};
