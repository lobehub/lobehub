import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  prefetchTopicMessagesTarget,
  TOPIC_PREFETCH_DWELL_MS,
  useCommandTopicPrefetch,
} from './useCommandTopicPrefetch';

const chatState = vi.hoisted(() => ({
  activeTopicId: 'tpc_active' as string | undefined,
  prefetchMessages: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/store/chat', () => ({
  useChatStore: {
    getState: () => chatState,
  },
}));

describe('prefetchTopicMessagesTarget', () => {
  beforeEach(() => {
    chatState.activeTopicId = 'tpc_active';
    chatState.prefetchMessages.mockClear();
  });

  it('prefetches plain agent topics immediately', () => {
    prefetchTopicMessagesTarget({ agentId: 'agt_1', groupId: null, topicId: 'tpc_1' });
    expect(chatState.prefetchMessages).toHaveBeenCalledTimes(1);
    expect(chatState.prefetchMessages).toHaveBeenCalledWith({
      agentId: 'agt_1',
      scope: 'main',
      topicId: 'tpc_1',
    });
  });

  it('skips missing ids, group topics, and the already-active topic', () => {
    prefetchTopicMessagesTarget(undefined);
    prefetchTopicMessagesTarget({ agentId: null, topicId: 'tpc_1' });
    prefetchTopicMessagesTarget({ agentId: 'agt_1', topicId: '' });
    prefetchTopicMessagesTarget({ agentId: 'agt_1', groupId: 'grp_1', topicId: 'tpc_1' });
    prefetchTopicMessagesTarget({ agentId: 'agt_1', topicId: 'tpc_active' });
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();
  });
});

describe('useCommandTopicPrefetch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    chatState.activeTopicId = 'tpc_active';
    chatState.prefetchMessages.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for dwell before prefetching and cancels rapid target changes', () => {
    const { rerender } = renderHook(
      ({ enabled, target }) => useCommandTopicPrefetch({ enabled, target }),
      {
        initialProps: {
          enabled: true,
          target: { agentId: 'agt_1', groupId: null, topicId: 'tpc_1' },
        },
      },
    );

    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS - 1);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();

    rerender({
      enabled: true,
      target: { agentId: 'agt_1', groupId: null, topicId: 'tpc_2' },
    });
    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS - 1);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(chatState.prefetchMessages).toHaveBeenCalledTimes(1);
    expect(chatState.prefetchMessages).toHaveBeenCalledWith({
      agentId: 'agt_1',
      scope: 'main',
      topicId: 'tpc_2',
    });
  });

  it('does not schedule prefetch when disabled or ineligible', () => {
    const { rerender } = renderHook(
      ({ enabled, target }) => useCommandTopicPrefetch({ enabled, target }),
      {
        initialProps: {
          enabled: false,
          target: { agentId: 'agt_1', groupId: null as string | null, topicId: 'tpc_1' },
        },
      },
    );
    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS * 2);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();

    rerender({
      enabled: true,
      target: { agentId: 'agt_1', groupId: 'grp_1', topicId: 'tpc_1' },
    });
    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS * 2);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();

    rerender({
      enabled: true,
      target: { agentId: 'agt_1', groupId: null, topicId: 'tpc_active' },
    });
    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS * 2);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();
  });

  it('clears the pending timer on unmount', () => {
    const { unmount } = renderHook(() =>
      useCommandTopicPrefetch({
        enabled: true,
        target: { agentId: 'agt_1', groupId: null, topicId: 'tpc_1' },
      }),
    );
    unmount();
    vi.advanceTimersByTime(TOPIC_PREFETCH_DWELL_MS * 2);
    expect(chatState.prefetchMessages).not.toHaveBeenCalled();
  });
});
