import { routesThroughGo } from '@/helpers/topicHarness';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/** Existing topics keep their binding even if the agent's default changes. */
export const useLoopBinding = (agentId?: string | null, topicId?: string | null) => {
  const harness = useChatStore((state) =>
    topicId ? topicSelectors.getTopicById(topicId)(state)?.metadata?.harness : undefined,
  );
  const initial = useAgentStore((state) =>
    !topicId && agentId ? state.agentMap[agentId]?.chatConfig?.newTopicHarness : undefined,
  );
  return routesThroughGo(topicId, harness, initial);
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
