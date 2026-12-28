import { useEffect } from 'react';

import { useChatStore } from '@/store/chat';

import type { TopicPreviewTarget } from '../types';

export const TOPIC_PREFETCH_DWELL_MS = 120;

export type PrefetchableTopicTarget = Pick<TopicPreviewTarget, 'agentId' | 'groupId' | 'topicId'>;

/**
 * Warms a plain agent topic's full message bucket so clicking a search result
 * mounts the conversation without waiting on the first network round-trip.
 */
export const prefetchTopicMessagesTarget = (target: PrefetchableTopicTarget | undefined): void => {
  if (!target?.topicId || !target.agentId || target.groupId) return;
  const chat = useChatStore.getState();
  if (target.topicId === chat.activeTopicId) return;
  void chat.prefetchMessages({ agentId: target.agentId, scope: 'main', topicId: target.topicId });
};

/**
 * Prefetches the currently hovered or keyboard-selected topic's messages after
 * a short dwell so rapid pointer sweeps never trigger a request storm.
 */
export const useCommandTopicPrefetch = ({
  enabled,
  target,
}: {
  enabled: boolean;
  target: PrefetchableTopicTarget | undefined;
}): void => {
  const agentId = target?.agentId;
  const groupId = target?.groupId;
  const topicId = target?.topicId;

  useEffect(() => {
    if (!enabled || !topicId || !agentId || groupId) return;
    if (topicId === useChatStore.getState().activeTopicId) return;

    const timer = window.setTimeout(() => {
      prefetchTopicMessagesTarget({ agentId, groupId, topicId });
    }, TOPIC_PREFETCH_DWELL_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [agentId, enabled, groupId, topicId]);
};
