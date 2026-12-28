import { runsExternalAgent } from '@lobechat/const';
import type { AgentHarness, ChatTopic } from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import type { AgentStoreState } from '@/store/agent/initialState';

import { getGatewayServerConfig } from './gatewayMode';
import { hasGoEngine, routesThroughGo } from './topicHarness';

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

/** Whether a loaded topic is bound to Go, on a deployment that has it. */
export const topicUsesGo = (topic: Pick<ChatTopic, 'id' | 'metadata'> | null | undefined) =>
  !!topic && routesThroughGo(getGatewayServerConfig(), topic.id, topic.metadata?.harness);

/**
 * Whether the run a topic names as its current one is of an engine this
 * deployment no longer has. Nothing will end it, so it must not look alive.
 */
export const isOrphanedGoRun = (metadata: ChatTopic['metadata']) =>
  metadata?.runningOperation?.engine === 'go-v1' && !hasGoEngine(getGatewayServerConfig());

/** Reads the shared agent property only for the first send. Neither the
 * current user's Lab preference nor configuration ACLs affect execution.
 */
export const usesGoHarness = (
  agentId: string | undefined,
  topicId: string | null | undefined,
  harness: AgentHarness | undefined,
): boolean => agentUsesGo(getAgentStoreState(), agentId, topicId, harness);
