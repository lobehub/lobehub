import { runsExternalAgent } from '@lobechat/const';
import { type AgentHarnessSetting, chooseTopicHarness } from '@lobechat/const/harness';
import type { ChatTopic, ConversationContext } from '@lobechat/types';

import { getAgentStoreState } from '@/store/agent';
import type { AgentStoreState } from '@/store/agent/initialState';

import { getGatewayServerConfig } from './gatewayMode';
import { hasGoEngine } from './topicHarness';

type Scope = Partial<Pick<ConversationContext, 'agentId' | 'groupId'>> & {
  /** The agent that answers, when it is not the one of the conversation. */
  executorId?: string;
  topicId?: string | null;
};
type TopicFacts = Pick<ChatTopic, 'metadata'> & Partial<Pick<ChatTopic, 'createdAt'>>;

/**
 * Whether the next round of a conversation is meant for the Go engine, as far as this client
 * knows. The server decides: it may still run the round on the previous engine, which its answer
 * then says. External agents and groups never use Go.
 *
 * @param topic the loaded topic. One that is not loaded counts as one of the previous engine.
 */
export const agentUsesGo = (
  state: Pick<AgentStoreState, 'agentMap'> | undefined,
  { agentId, executorId = agentId, groupId, topicId }: Scope,
  topic: TopicFacts | null | undefined,
): boolean => {
  if (groupId || !hasGoEngine(getGatewayServerConfig())) return false;
  const agentOf = (id?: string) => (id ? state?.agentMap?.[id] : undefined);
  if (runsExternalAgent(agentOf(executorId))) return false;
  // The topic goes by its own agent, whoever answers in it.
  const setting = agentOf(agentId)?.chatConfig as AgentHarnessSetting | undefined;
  if (!topicId) return setting?.newTopicHarness === 'go-v1';
  return !!topic && chooseTopicHarness(setting, topic).harness === 'go-v1';
};

/** `agentUsesGo` outside of React. */
export const usesGoHarness = (scope: Scope, topic: TopicFacts | null | undefined): boolean =>
  agentUsesGo(getAgentStoreState(), scope, topic);

/**
 * Whether the Go engine may have run rounds of a topic, whatever its next one uses. Its history
 * and its threads keep what that engine wrote.
 */
export const knowsGo = (topic: Pick<ChatTopic, 'metadata'> | null | undefined): boolean =>
  hasGoEngine(getGatewayServerConfig()) &&
  (topic?.metadata?.harness === 'go-v1' || !!topic?.metadata?.harnessUpgrade);

/** Whether a run of the Go engine is the current one of a topic, on a deployment that has it. */
export const runsOnGo = (topic: Pick<ChatTopic, 'metadata'> | null | undefined): boolean =>
  topic?.metadata?.runningOperation?.engine === 'go-v1' && hasGoEngine(getGatewayServerConfig());

/**
 * Whether the run a topic names as its current one is of an engine this
 * deployment no longer has. Nothing will end it, so it must not look alive.
 */
export const isOrphanedGoRun = (metadata: ChatTopic['metadata']) =>
  metadata?.runningOperation?.engine === 'go-v1' && !hasGoEngine(getGatewayServerConfig());
