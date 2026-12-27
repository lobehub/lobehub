'use client';

import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/slices/topic/selectors';

import { useChatInputStore } from '../store';
import { useTopicId } from './useTopicId';

export const useTopicConversationMode = () => {
  const topicId = useTopicId();
  const committedMode = useChatStore((s) =>
    topicId ? topicSelectors.getTopicById(topicId)(s)?.metadata?.conversationMode : undefined,
  );
  const messageMode = useChatInputStore(
    (s) =>
      s.contextWindow?.history.findLast(
        (message) => message.role === 'user' && message.metadata?.conversationMode,
      )?.metadata?.conversationMode,
  );
  const hasUserTurn = useChatInputStore(
    (s) => s.contextWindow?.history.some((message) => message.role === 'user') ?? false,
  );
  const rawMode = topicId ? (committedMode ?? messageMode) : undefined;
  return {
    conversationMode: rawMode ? ('agent' as const) : undefined,
    isModeLocked: !!topicId && (!!committedMode || !!messageMode || hasUserTurn),
  };
};
