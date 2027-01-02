import { runsExternalAgent } from '@lobechat/const';
import { type AgentHarnessSetting, chooseTopicHarness } from '@lobechat/const/harness';
import type { AgentHarness, ChatTopic } from '@lobechat/types';

import { useGuestRun } from '@/features/ChannelRunTopics/useGuestRun';
import { hasGoEngine } from '@/helpers/topicHarness';
import { useHarnessSettings } from '@/hooks/useHarnessSettings';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useServerConfigStore } from '@/store/serverConfig';

import { topicEngineStates } from './state';

interface TopicEngineParams {
  agentId?: string;
  /** The row of the host, when the chat store has none. */
  row?: Pick<ChatTopic, 'metadata'> & Partial<Pick<ChatTopic, 'createdAt'>>;
  topicId?: string | null;
}

/**
 * The engine that was chosen for a topic, by itself or by its agent. Nothing where there is no such
 * choice: a topic that does not exist yet takes the engine of its agent, an external agent has one
 * of its own, a group and a guest cannot choose, and one the rollout brought was not chosen.
 */
export const useTopicEngineChoice = ({
  agentId,
  row,
  topicId,
}: TopicEngineParams): AgentHarness | undefined => {
  const stored = useChatStore((s) =>
    topicId ? topicSelectors.getTopicById(topicId)(s) : undefined,
  );
  const isGroup = useChatStore((s) => !!topicId && topicSelectors.isGroupTopic(topicId)(s));
  const isGuestRun = !!useGuestRun(topicId ?? undefined);
  const isOffered = useHarnessSettings(agentId);
  const isExternal = useAgentStore((s) => !!agentId && runsExternalAgent(s.agentMap[agentId]));
  const setting = useAgentStore((s) => (agentId ? s.agentMap[agentId]?.chatConfig : undefined));

  const topic = stored ?? row;
  if (!topicId || !topic || isGroup || isGuestRun || isExternal) return;
  const { harness, harnessUpgrade } = topic.metadata ?? {};
  // The rollout brings topics of people who never saw this choice, and does not show it to them.
  const isChosen = harnessUpgrade ? harnessUpgrade.source !== 'rollout' : harness === 'go-v1';
  if (!isOffered && !isChosen) return;
  return chooseTopicHarness(setting as AgentHarnessSetting | undefined, topic).harness;
};

export interface TopicEngine {
  /** What was chosen. */
  choice: AgentHarness;
  /** What the next round uses. */
  engine: AgentHarness;
  /** Why the next round does not use what was chosen. */
  kept?: 'not_deployed' | 'paused';
}

/** `useTopicEngineChoice`, with what only the server knows: for the open topic, not for a list. */
export const useTopicEngine = (params: TopicEngineParams): TopicEngine | undefined => {
  const { topicId } = params;
  const choice = useTopicEngineChoice(params);
  const isDeployed = useServerConfigStore((s) => hasGoEngine(s.serverConfig));
  const operationId = useChatStore((s) =>
    topicId
      ? topicSelectors.getTopicById(topicId)(s)?.metadata?.runningOperation?.operationId
      : undefined,
  );
  const { data } = topicEngineStates.useReplica(
    topicId && choice === 'go-v1' && isDeployed ? { choice, operationId, topicId } : null,
  );
  if (!choice) return;
  const isNew = choice === 'go-v1';
  const kept = !isNew
    ? undefined
    : !isDeployed
      ? 'not_deployed'
      : data?.paused
        ? 'paused'
        : undefined;
  return {
    choice,
    engine: isNew && !kept ? 'go-v1' : 'legacy',
    kept,
  };
};
