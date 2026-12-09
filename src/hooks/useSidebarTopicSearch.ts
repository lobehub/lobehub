import { normalizeSidebarTopicSources } from '@/const/topic';
import { useTopicOnlyMine } from '@/hooks/useTopicOnlyMine';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';

/**
 * Server-side topic search for the active agent's sidebar surfaces (topic
 * drawers, mobile search). Applies the same per-agent "only mine" filter as
 * the list, so a search never brings back topics the list is hiding, and keeps
 * Channel runs when the agent's "Source" filter lists them. An empty
 * keyword disables the request.
 */
export const useSidebarTopicSearch = (keywords: string | undefined) => {
  const [activeAgentId, useSearchTopics] = useChatStore((s) => [
    s.activeAgentId,
    s.useSearchTopics,
  ]);
  const onlyMine = useTopicOnlyMine();
  const includeChannel = useAgentStore((s) =>
    normalizeSidebarTopicSources(
      agentSelectors.currentAgentConfig(s)?.chatConfig?.topicSources,
    ).includes('channel'),
  );

  return useSearchTopics(keywords, {
    agentId: activeAgentId,
    onlyMine,
    ...(includeChannel && { includeChannel }),
  });
};
