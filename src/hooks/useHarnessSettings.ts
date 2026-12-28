import { runsExternalAgent } from '@lobechat/const';

import { useAgentStore } from '@/store/agent';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

/**
 * Whether the engine choices of an agent and its topics are shown. Someone who may turn the new
 * engine on finds them after the Lab preference; an agent that is already set to it always shows
 * them, so that it can be turned off. External agents bring an engine of their own.
 */
export const useHarnessSettings = (agentId: string | undefined) => {
  const lab = useUserStore(labPreferSelectors.showHarnessSettings);
  const offered = useServerConfigStore((s) => !!s.serverConfig.goAgentGatewayUrl);
  const configurable = useServerConfigStore(serverConfigSelectors.harnessConfigurable);
  return useAgentStore((s) => {
    const agent = agentId ? s.agentMap[agentId] : undefined;
    if (!offered || !agentId || runsExternalAgent(agent)) return false;
    return agent?.chatConfig?.newTopicHarness === 'go-v1' || (lab && configurable);
  });
};
