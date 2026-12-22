import type { ChannelRunTopic, TopicGroupMode } from '@lobechat/types';

import { useChannelRunTopics } from '@/features/ChannelRunTopics/useChannelRunTopics';
import { useChannelSidebarEnabled } from '@/hooks/useChannelSidebarEnabled';
import { useChatStore } from '@/store/chat';

import { useTopicListScope } from '../TopicListScope';
import { useAgentTopicGroupMode } from './useAgentTopicGroupMode';
import { useAgentTopicSources } from './useAgentTopicSources';

/** Group modes whose axis is time, so a Channel run has a place among the Agent's own topics. */
const INLINE_GROUP_MODES = new Set<TopicGroupMode>(['byTime', 'flat']);

const EMPTY: ChannelRunTopic[] = [];

/**
 * Where the Agent's Channel runs show while the topic filter's 「Channel」 source is picked:
 * - `inline`: among its own topics by time, in the time and flat modes of the Agent's list;
 * - `groups`: as `# channel` groups after the list, in modes with no time axis (project, status,
 *   agent, device) and in a project-scoped list;
 * - `none`: the source is not picked, or Channels are off in the outer sidebar.
 *
 * `topics` is filled only for `inline`; the trailing groups read their own list.
 */
export const useSidebarChannelRunTopics = () => {
  const agentId = useChatStore((s) => s.activeAgentId);
  const { sources } = useAgentTopicSources();
  const channelsEnabled = useChannelSidebarEnabled();
  const { topicGroupMode } = useAgentTopicGroupMode();
  const scope = useTopicListScope();

  const picked = channelsEnabled && !!agentId && sources.includes('channel');
  const placement: 'groups' | 'inline' | 'none' = !picked
    ? 'none'
    : !scope && INLINE_GROUP_MODES.has(topicGroupMode)
      ? 'inline'
      : 'groups';

  const { error, retry, topics } = useChannelRunTopics(agentId, placement === 'inline');

  return { agentId, error, placement, retry, topics: placement === 'inline' ? topics : EMPTY };
};
