import { agentUsesGo, knowsGo } from '@/helpers/agentHarness';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/** Whether the next round of a conversation is meant for the Go engine. */
export const useTurnBinding = (agentId?: string | null, topicId?: string | null) => {
  const topic = useChatStore((state) =>
    topicId ? topicSelectors.getTopicById(topicId)(state) : undefined,
  );
  const isGroup = useChatStore((state) => !!topicId && topicSelectors.isGroupTopic(topicId)(state));
  return useAgentStore(
    (state) => !isGroup && agentUsesGo(state, { agentId: agentId ?? undefined, topicId }, topic),
  );
};

/** Whether the Go engine runs a topic next, or ran it before: its threads have turns of their own. */
export const useKnowsGo = (agentId?: string | null, topicId?: string | null) => {
  const next = useTurnBinding(agentId, topicId);
  const known = useChatStore(
    (state) => !!topicId && knowsGo(topicSelectors.getTopicById(topicId)(state)),
  );
  return next || known;
};
