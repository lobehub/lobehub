import type { ShareVisitorTopicGroup } from '@lobechat/types';

import { useClientDataSWR } from '@/libs/swr';
import { channelService } from '@/services/channel';
import { CHANNEL_IDLE_REFRESH_MS } from '@/store/channel/action';

const EMPTY: ShareVisitorTopicGroup[] = [];

/**
 * Visitors' run topics with the Agent's share, by visitor, with the first read's loading state.
 * Empty unless the share lets its owner read visitor conversations. Visitors keep talking without
 * notifying the owner, so the list refreshes like the idle Channel list. `mutate` re-reads it, e.g.
 * right after the owner allows reading visitor conversations. A failed read keeps `groups` empty,
 * so check `error` before calling the list empty.
 */
export const useShareVisitorTopicGroups = (agentId: string | undefined) => {
  const { data, error, isLoading, mutate } = useClientDataSWR(
    agentId ? ['shareVisitorTopics', agentId] : null,
    () => channelService.shareVisitorTopics(agentId!),
    // Most Agents are never shared: read once on open, and keep polling only while there are
    // visitors to follow.
    { refreshInterval: (latest) => (latest?.length ? CHANNEL_IDLE_REFRESH_MS : 0) },
  );
  // `enabled` is always true now that Channels do not depend on the `channel` flag; kept so
  // existing readers keep compiling.
  return { enabled: true, error, groups: data ?? EMPTY, isLoading, mutate };
};

/** Visitors' run topics with the Agent's share, by visitor. */
export const useShareVisitorTopics = (agentId: string | undefined) =>
  useShareVisitorTopicGroups(agentId).groups;

/** A visitor's run topic with its transcript. A visitor may still be talking, so it refreshes. */
export const useShareVisitorTopic = (topicId: string | undefined) =>
  useClientDataSWR(
    topicId ? ['shareVisitorTopic', topicId] : null,
    () => channelService.shareVisitorTopic(topicId!),
    { refreshInterval: CHANNEL_IDLE_REFRESH_MS },
  );
