import type { ChannelRunTopic } from '@lobechat/types';
import { useCallback, useMemo } from 'react';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { groupChannelRunTopicsByChannel } from './channelGroups';
import { useChannelRunTopics } from './useChannelRunTopics';

/**
 * The Agent's Channel run topics grouped by Channel for the end of the sidebar topic list.
 * Groups start collapsed and remember being opened (by Channel id, across Agents and reloads),
 * and the list refreshes only while one of them is open: the collapsed headers show counts only.
 */
export const useChannelRunTopicListGroups = (agentId: string) => {
  const expandedMap = useGlobalStore(systemStatusSelectors.expandedChannelRunTopicGroups);
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);

  // Stable between renders: SWR restarts its refresh timer whenever this function changes.
  // Hidden tabs are already skipped by SWR (`refreshWhenHidden` is off).
  const poll = useCallback(
    (latest: ChannelRunTopic[]) => latest.some((topic) => expandedMap?.[topic.channel.id] === true),
    [expandedMap],
  );
  const { error, loading, retry, topics } = useChannelRunTopics(agentId, true, { poll });
  const groups = useMemo(() => groupChannelRunTopicsByChannel(topics), [topics]);
  const expandedKeys = useMemo(
    () => groups.map((group) => group.channel.id).filter((id) => expandedMap?.[id] === true),
    [expandedMap, groups],
  );

  const setExpandedKeys = useCallback(
    (keys: string[]) => {
      updateSystemStatus({
        expandedChannelRunTopicGroups: Object.fromEntries(
          groups.map((group) => [group.channel.id, keys.includes(group.channel.id)]),
        ),
      });
    },
    [groups, updateSystemStatus],
  );

  return { error, expandedKeys, groups, loading, retry, setExpandedKeys };
};
