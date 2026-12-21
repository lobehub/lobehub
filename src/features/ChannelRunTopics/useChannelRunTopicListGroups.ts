import { useCallback, useMemo } from 'react';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { groupChannelRunTopicsByChannel } from './channelGroups';
import { useChannelRunTopics } from './useChannelRunTopics';

/**
 * The Agent's Channel run topics grouped by Channel for the end of the sidebar topic list.
 * Groups start collapsed and remember being opened (by Channel id, across Agents and reloads).
 * The list keeps refreshing while it is shown, collapsed groups included: a run in a new Channel
 * must still add its group, and a collapsed header's count must stay current. Collapsing the
 * Topics section unmounts it, which stops the refresh.
 */
export const useChannelRunTopicListGroups = (agentId: string) => {
  const expandedMap = useGlobalStore(systemStatusSelectors.expandedChannelRunTopicGroups);
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);

  const { error, loading, retry, topics } = useChannelRunTopics(agentId, true);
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
