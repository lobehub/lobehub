import { runsExternalAgent } from '@lobechat/const';

import { useHarnessSettings } from '@/hooks/useHarnessSettings';
import { useUpgradeTopicHarness } from '@/hooks/useUpgradeTopicHarness';
import { useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/**
 * The engine of the open topic, where there is something to tell about it. A topic that does not
 * exist yet has none: it takes the one its agent is set to.
 */
export const useTopicEngine = (agentId: string) => {
  const topicId = useChatStore((s) =>
    s.activeAgentId === agentId && !s.activeGroupId ? s.activeTopicId : undefined,
  );
  const isNew = useChatStore(
    (s) => !!topicId && topicSelectors.getTopicById(topicId)(s)?.metadata?.harness === 'go-v1',
  );
  const showHarness = useHarnessSettings(agentId);
  const external = useAgentStore((s) => runsExternalAgent(s.agentMap[agentId]));
  const upgradeTopicHarness = useUpgradeTopicHarness();

  if (!topicId || external || !(showHarness || isNew)) return;
  return { isNew, upgrade: () => upgradeTopicHarness(topicId) };
};
