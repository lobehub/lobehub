import { agentUsesGo } from '@/helpers/agentHarness';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/** Existing topics keep their binding even if the agent's default changes. */
export const useLoopBinding = (agentId?: string | null, topicId?: string | null) => {
  const harness = useChatStore((state) =>
    topicId ? topicSelectors.getTopicById(topicId)(state)?.metadata?.harness : undefined,
  );
  return useAgentStore((state) => agentUsesGo(state, agentId, topicId, harness));
};
