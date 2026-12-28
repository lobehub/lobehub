import { runsExternalAgent } from '@lobechat/const';

import { useAgentStore } from '@/store/agent';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

/**
 * Whether the engine choices of an agent and its topics are shown. The Lab preference shows them,
 * also where the server has no new engine yet. An agent that is already set to it always shows
 * them, so that it can be turned off. External agents bring an engine of their own.
 */
export const useHarnessSettings = (agentId: string | undefined) => {
  const lab = useUserStore(labPreferSelectors.showHarnessSettings);
  return useAgentStore((s) => {
    const agent = agentId ? s.agentMap[agentId] : undefined;
    if (!agentId || runsExternalAgent(agent)) return false;
    return lab || agent?.chatConfig?.newTopicHarness === 'go-v1';
  });
};
