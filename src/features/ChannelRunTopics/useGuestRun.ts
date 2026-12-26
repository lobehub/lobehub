import type { ChannelRunTopicSource } from '@lobechat/types';

import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/**
 * The Channel run behind a topic when it is a guest's conversation: the viewer reads it, and only
 * the guest continues it, from the Channel. Undefined for every other topic.
 */
export const useGuestRun = (
  topicId: string | null | undefined,
): ChannelRunTopicSource | undefined =>
  useChatStore((s) => {
    const run = topicId ? topicSelectors.getTopicById(topicId)(s)?.channelRun : undefined;
    return run?.forGuest ? run : undefined;
  });
