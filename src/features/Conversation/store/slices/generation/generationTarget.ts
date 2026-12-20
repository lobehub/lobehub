import type { ConversationContext } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { t } from 'i18next';

import { useChatStore } from '@/store/chat';
import { selectRuntimeType } from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import { resolveSendHarness } from '@/store/chat/slices/agentRun/actions/entries/conversationLifecycle/sendHarness';

import { ensureEffectiveAgencyAccess, getEffectiveAgencyConfig } from './heteroRun';

/** A retry is tied to its original topic, including a deep link absent from
 * the sidebar. A local desktop CLI must never take over a Go-owned branch. */
export const generationTarget = async (context: ConversationContext) => {
  const { agentId, topicId } = context;
  const { go, boundTopic, unavailable } = await resolveSendHarness(useChatStore.getState, context);
  if (unavailable) {
    toast.error(t('runHarness.unavailable', { ns: 'chat' }));
    return;
  }
  await ensureEffectiveAgencyAccess(agentId);
  const { agencyConfig, isWorkspaceAgent, workspaceScoped } = getEffectiveAgencyConfig(
    agentId,
    boundTopic,
  );
  const heterogeneousProvider = agencyConfig?.heterogeneousProvider;
  if (go && heterogeneousProvider) {
    // Delegated CLIs currently accept only independent prompts. Reject before a
    // retry changes the branch, dispatches a local command, or removes a row.
    toast.error(t('runHarness.unsupported', { ns: 'chat' }));
    return;
  }
  const runtimeType =
    go || context.agentShareId
      ? 'gateway'
      : selectRuntimeType({
          boundDeviceId: agencyConfig?.boundDeviceId,
          executionTarget: agencyConfig?.executionTarget,
          heterogeneousProvider,
          isGatewayMode: useChatStore.getState().isGatewayModeEnabled(agentId, topicId),
          isWorkspaceAgent,
          workspaceScoped,
        });
  return { heterogeneousProvider, runtimeType, topic: boundTopic };
};
