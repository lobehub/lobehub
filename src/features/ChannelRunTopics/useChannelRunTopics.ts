import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';
import type { ChannelRunTopic } from '@lobechat/types';
import { useMemo } from 'react';

import {
  fetchChannelRunTopic,
  fetchChannelRunTopics,
} from '@/business/client/channel/channelRunTopics';
import { useClientDataSWR } from '@/libs/swr';

/**
 * The Agent's Channel run topics the caller may read, read only while `enabled`. Members keep
 * asking the Agent in its Channels without notifying this page, so the list refreshes like the
 * idle Channel list while `poll` holds. `poll` may be judged from the latest topics, so a caller
 * showing collapsed groups can stop refreshing until one of them is opened.
 */
export const useChannelRunTopics = (
  agentId: string | undefined,
  enabled: boolean,
  { poll = true }: { poll?: boolean | ((topics: ChannelRunTopic[]) => boolean) } = {},
) => {
  // Memoized on `poll`: SWR restarts its refresh timer whenever this option changes identity.
  const refreshInterval = useMemo(
    () =>
      typeof poll === 'function'
        ? (latest?: ChannelRunTopic[]) => (poll(latest ?? []) ? CHANNEL_IDLE_REFRESH_MS : 0)
        : poll
          ? CHANNEL_IDLE_REFRESH_MS
          : 0,
    [poll],
  );
  const { data, error, isLoading, mutate } = useClientDataSWR(
    enabled && agentId ? ['agentTopicManager', 'channelRunTopics', agentId] : null,
    () => fetchChannelRunTopics(agentId!),
    { refreshInterval },
  );
  return {
    error: enabled && !data ? error : undefined,
    loading: enabled && isLoading,
    retry: () => void mutate(),
    topics: enabled ? (data ?? []) : [],
  };
};

/** A run updated this recently may still be going, so its transcript keeps refreshing. */
const LIVE_RUN_WINDOW_MS = 10 * 60 * 1000;

/**
 * A Channel run topic with its transcript. It refreshes only while the run may still be going:
 * the transcript is read whole, so an idle run is not re-read on every interval.
 */
export const useChannelRunTopic = (topicId: string | undefined) =>
  useClientDataSWR(
    topicId ? ['channelRunTopic', topicId] : null,
    () => fetchChannelRunTopic(topicId!),
    {
      refreshInterval: (data) =>
        data && Date.now() - new Date(data.topic.updatedAt).getTime() > LIVE_RUN_WINDOW_MS
          ? 0
          : CHANNEL_IDLE_REFRESH_MS,
    },
  );
