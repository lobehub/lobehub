import { topicListFilterOf } from '@/store/chat/slices/topic/projection';
import type { ChatStore } from '@/store/chat/store';
import { topicMapKey } from '@/store/chat/utils/topicMapKey';

/** The active topic-list filter, forwarded to `sendMessageInServer` (see `topicListFilterOf`). */
export const getTopicFilter = (get: () => ChatStore, agentId?: string, groupId?: string) =>
  agentId || groupId
    ? topicListFilterOf(get().topicDataMap[topicMapKey({ agentId, groupId })])
    : undefined;
