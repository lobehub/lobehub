'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';

import { useBusinessModelListGuard } from '@/business/client/hooks/useBusinessModelListGuard';
import { useAgentModelSelection } from '@/features/ChatInput/hooks/useAgentModelSelection';
import {
  CHAT_MODEL_QUERY,
  CHAT_PROVIDER_QUERY,
  planChatModelDeepLink,
} from '@/features/ChatInput/modelDeepLink/resolveChatModelDeepLink';
import { useConversationStore } from '@/features/Conversation';
import { useEnabledChatModels } from '@/hooks/useEnabledChatModels';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';
import { useAiInfraStore } from '@/store/aiInfra';
import { useChatStore } from '@/store/chat';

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
  const isAgentConfigLoading = useAgentStore(agentSelectors.isAgentConfigLoading);
  const { canSelectModel, isModelLoading } = useAgentModelSelection(agentId);
  // An external runtime (Claude Code, Codex…) runs its own model, not a staged one.
  const isHeterogeneous = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const enabledList = useEnabledChatModels();
  const isModelListReady = useAiInfraStore((s) => s.isInitAiProviderRuntimeState);
  const guard = useBusinessModelListGuard();
  const lastProcessedRef = useRef<string | null>(null);

  const model = searchParams.get(CHAT_MODEL_QUERY);
  const provider = searchParams.get(CHAT_PROVIDER_QUERY);

  useEffect(() => {
    if (model === null && provider === null) return;

    const plan = planChatModelDeepLink({
      canSelectModel: canSelectModel && !isHeterogeneous,
      enabledList,
      guard,
      hasConversation: !!context.topicId || !!context.subAgentId,
      model,
      provider,
      ready: !!agentId && !isAgentConfigLoading && !isModelLoading && isModelListReady,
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
    context.subAgentId,
    context.topicId,
    enabledList,
    guard,
    isAgentConfigLoading,
    isHeterogeneous,
    isModelListReady,
    isModelLoading,
    model,
    provider,
    setSearchParams,
  ]);

  return null;
};

export default ModelFromUrl;
