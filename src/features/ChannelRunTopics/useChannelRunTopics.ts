import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';

import {
  fetchChannelRunTopic,
  fetchChannelRunTopics,
} from '@/business/client/channel/channelRunTopics';
import { useClientDataSWR, useClientPollingSWR } from '@/libs/swr';

import { rememberChannelRunTopics } from './knownChannelRunTopics';

/**
 * The Agent's Channel run topics the caller may read, read only while the 「Channel」 source is
 * picked. Members keep asking the Agent in its Channels without notifying this page, so the list
 * refreshes like the idle Channel list. Uses `useClientPollingSWR` so multiple mounted sidebar
 * readers (header toggle, list, and grouped/flat content) share one dedupe window instead of
 * firing staggered duplicate polls.
 */
export const useChannelRunTopics = (agentId: string | undefined, enabled: boolean) => {
  const { data, error, isLoading, mutate } = useClientPollingSWR(
    enabled && agentId ? ['agentTopicManager', 'channelRunTopics', agentId] : null,
    async () => rememberChannelRunTopics(await fetchChannelRunTopics(agentId!)),
    { refreshInterval: CHANNEL_IDLE_REFRESH_MS },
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
    async () => {
      const detail = await fetchChannelRunTopic(topicId!);
      if (detail) rememberChannelRunTopics([detail.topic]);
      return detail;
    },
    {
      refreshInterval: (data) =>
        data && Date.now() - new Date(data.topic.updatedAt).getTime() > LIVE_RUN_WINDOW_MS
          ? 0
          : CHANNEL_IDLE_REFRESH_MS,
    },
  );
