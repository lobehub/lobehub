'use client';

import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useAgentModelSelection } from '@/features/ChatInput/hooks/useAgentModelSelection';
import { useConversationStore } from '@/features/Conversation';
import { useConversationResourceAccess } from '@/features/Conversation/hooks/useConversationResourceAccess';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { useAiInfraStore } from '@/store/aiInfra';
import { useChatStore } from '@/store/chat';

import {
  CHAT_MODEL_QUERY,
  CHAT_PROVIDER_QUERY,
  isChatModelDeepLinkRouteSettled,
  planChatModelDeepLink,
} from './resolveChatModelDeepLink';

/**
 * ModelFromUrl
 *
 * Opens the blank conversation on the model a `?model=` (optionally
 * `&provider=`) link names. The model is staged for this one conversation only
 * (`pendingNewTopicModel`, pinned by its first send), never written to the
 * agent, so a website link cannot change the user's default model. A model the
 * viewer cannot run is dropped silently and the conversation keeps its default.
 *
 * The parameters are one-shot: they are removed once decided, which also
 * releases a `?message=` that `MessageFromUrl` holds until the model is set.
 */
const ModelFromUrl = () => {
  const [searchParams, setSearchParams] = useSearchParams();
  const context = useConversationStore((s) => s.context);
  const agentId = context.agentId;
  const { aid: routeAgentId, topicId: routeTopicId } = useParams<{
    aid?: string;
    topicId?: string;
  }>();
  const isAgentConfigLoading = useAgentStore(agentSelectors.isAgentConfigLoading);
  const { canSelectModel, isModelLoading } = useAgentModelSelection(agentId);
  // Mounted beside the composer, not inside its ChatInputProvider, so the
  // selection hook above cannot see the shared agent's General access.
  const { canUseResource, isAccessLoading } = useConversationResourceAccess();
  // An external runtime (Claude Code, Codex…) runs its own model, not a staged one.
  const isHeterogeneous = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const enabledList = useEnabledChatModels();
  const isModelListReady = useAiInfraStore((s) => s.isInitAiProviderRuntimeState);
  const guard = useBusinessModelListGuard();
  const lastProcessedRef = useRef<string | null>(null);

  const model = searchParams.get(CHAT_MODEL_QUERY);
  const provider = searchParams.get(CHAT_PROVIDER_QUERY);

  useEffect(() => {
    if (model === null && provider === null) {
      // A later link with the same params (same mount) must run again.
      lastProcessedRef.current = null;
      return;
    }

    const plan = planChatModelDeepLink({
      canSelectModel: canSelectModel && canUseResource && !isHeterogeneous,
      enabledList,
      guard,
      hasConversation: !!context.topicId || !!context.subAgentId,
      model,
      provider,
      ready:
        isChatModelDeepLinkRouteSettled({
          agentId,
          contextTopicId: context.topicId,
          routeAgentId,
          routeTopicId,
        }) &&
        !isAgentConfigLoading &&
        !isModelLoading &&
        !isAccessLoading &&
        isModelListReady,
    });
    if (plan === 'wait' || !agentId) return;

    const signature = `${agentId}::${model}::${provider}`;
    if (lastProcessedRef.current === signature) return;
    lastProcessedRef.current = signature;

    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete(CHAT_MODEL_QUERY);
        next.delete(CHAT_PROVIDER_QUERY);
        return next;
      },
      { replace: true },
    );

    if (plan.target) useChatStore.getState().setPendingNewTopicModel({ agentId, ...plan.target });
  }, [
    agentId,
    canSelectModel,
    canUseResource,
    context.subAgentId,
    context.topicId,
    enabledList,
    guard,
    isAccessLoading,
    isAgentConfigLoading,
    isHeterogeneous,
    isModelListReady,
    isModelLoading,
    model,
    provider,
    routeAgentId,
    routeTopicId,
    setSearchParams,
  ]);

  return null;
};

export default ModelFromUrl;
