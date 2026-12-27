import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';

import { fetchChannelRunTopics } from '@/business/client/channel/channelRunTopics';
import { useClientPollingSWR } from '@/libs/swr';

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
    () => fetchChannelRunTopics(agentId!),
    { refreshInterval: CHANNEL_IDLE_REFRESH_MS },
  );
  return {
    error: enabled && !data ? error : undefined,
    loading: enabled && isLoading,
    retry: () => void mutate(),
    topics: enabled ? (data ?? []) : [],
  };
};
