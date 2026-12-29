import { CHANNEL_IDLE_REFRESH_MS } from '@lobechat/const';
import type { ChannelRunTopic } from '@lobechat/types';

import { fetchChannelRunTopics } from '@/business/client/channel/channelRunTopics';
import { createReplicaSlice, defineReplica, recordLens } from '@/libs/replica';
import type { ChatStore } from '@/store/chat';
import type { StoreSetter } from '@/store/types';

/**
 * An Agent's Channel run topics the caller may read (`channelRunTopicsMap[agentId]`). Members ask
 * the Agent in its Channels without notifying this page; the list re-reads when a Channel
 * announces a change, and each idle-Channel interval without push. Live state: memory only.
 */
export const channelRunTopicsResource = defineReplica<string, ChannelRunTopic[]>({
  key: (agentId) => agentId,
  name: 'channelRunTopics',
  storage: 'memory',
  version: 1,
});

export const createChannelRunTopicsSlice = ({
  get,
  set,
}: {
  get: () => ChatStore;
  set: StoreSetter<ChatStore>;
}) =>
  createReplicaSlice(channelRunTopicsResource, {
    actionPrefix: 'channelRunTopics',
    fetcher: (agentId) => fetchChannelRunTopics(agentId),
    get,
    live: { fallbackMs: CHANNEL_IDLE_REFRESH_MS, topics: [{ kind: 'channel' }] },
    set,
    stateKey: 'channelRunTopicsReplica',
    view: recordLens<ChatStore, ChannelRunTopic[]>('channelRunTopicsMap'),
  });
