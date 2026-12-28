import { runsExternalAgent } from '@lobechat/const';
import type { AgentHarness } from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import type { AgentStoreState } from '@/store/agent/initialState';

import { getGatewayServerConfig } from './gatewayMode';
import { routesThroughGo } from './topicHarness';

/** An external agent runs on the previous engine even in a topic bound to Go. */
export const agentUsesGo = (
  state: Pick<AgentStoreState, 'agentMap'> | undefined,
  agentId: string | null | undefined,
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
): boolean => {
  const agent = agentId ? state?.agentMap?.[agentId] : undefined;
  return (
    !runsExternalAgent(agent) &&
    routesThroughGo(getGatewayServerConfig(), topicId, harness, agent?.chatConfig?.newTopicHarness)
  );
};

/** Reads the shared agent property only for the first send. Neither the
 * current user's Lab preference nor configuration ACLs affect execution.
 */
export const usesGoHarness = (
  agentId: string | undefined,
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
): boolean => agentUsesGo(getAgentStoreState(), agentId, topicId, harness);
