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

/** During an upgrade, a pre-existing run still uses the gateway that accepted it. */
export function useDeviceEngine(agentId?: string | null, topicId?: string | null) {
  const go = useLoopBinding(agentId, topicId);
  const running = useChatStore((state) => {
    const operation = topicId
      ? topicSelectors.getTopicById(topicId)(state)?.metadata?.runningOperation
      : undefined;
    return operation ? operation.engine === 'go-v1' : undefined;
  });
  return (running ?? go) ? ('go-v1' as const) : undefined;
}
