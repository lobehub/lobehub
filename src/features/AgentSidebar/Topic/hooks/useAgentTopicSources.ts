import { useCallback, useMemo } from 'react';

import { normalizeSidebarTopicSources, type SidebarTopicSource } from '@/const/topic';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

/**
 * Topic sources one agent's sidebar lists, stored on the agent
 * (`chatConfig.topicSources`) so each agent keeps its own choice. Without an
 * `agentId` it reads and writes the active agent.
 */
export const useAgentTopicSources = (agentId?: string) => {
  const raw = useAgentStore((s) =>
    agentId
      ? agentSelectors.getAgentConfigById(agentId)(s)?.chatConfig?.topicSources
      : agentSelectors.currentAgentConfig(s)?.chatConfig?.topicSources,
  );
  const [updateAgentChatConfig, updateAgentChatConfigById] = useAgentStore((s) => [
    s.updateAgentChatConfig,
    s.updateAgentChatConfigById,
  ]);

  const sources = useMemo(() => normalizeSidebarTopicSources(raw), [raw]);

  const updateSources = useCallback(
    async (topicSources: SidebarTopicSource[]) => {
      if (agentId) await updateAgentChatConfigById(agentId, { topicSources });
      else await updateAgentChatConfig({ topicSources });
    },
    [agentId, updateAgentChatConfig, updateAgentChatConfigById],
  );

  return { sources, updateSources };
};
