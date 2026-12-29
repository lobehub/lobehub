import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as RealtimeModule from '@/libs/realtime';

import { TOPIC_COMMENTS_POLL_INTERVAL, useTopicCommentEvents } from './useTopicCommentEvents';

const push = vi.hoisted(() => ({
  handler: undefined as (() => unknown) | undefined,
  status: 'off' as 'connecting' | 'live' | 'off',
  topics: [] as unknown[],
  visible: true,
}));

vi.mock('@/libs/realtime', async (importOriginal) => ({
  ...(await importOriginal<typeof RealtimeModule>()),
  useRealtimeTopics: (topics: unknown[], handler: () => unknown) => {
    push.topics = topics;
    push.handler = topics.length > 0 ? handler : undefined;
  },
  useRealtimeTopicsStatus: (topics: unknown[]) => (topics.length > 0 ? push.status : 'off'),
}));
vi.mock('@/utils/client/pageVisibility', () => ({ isPageVisible: () => push.visible }));

const advance = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('useTopicCommentEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    push.status = 'off';
    push.visible = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("listens to the topic's comment events on its resource stream", () => {
    renderHook(() => useTopicCommentEvents('tpc_1', vi.fn()));
    expect(push.topics).toEqual([
      { events: ['topic.commentsChanged'], id: 'tpc_1', kind: 'resource', type: 'topic' },
    ]);
  });

  it('debounces a burst of notices into one refresh', async () => {
    const refresh = vi.fn(async () => {});
    renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    act(() => {
      push.handler?.();
      push.handler?.();
      push.handler?.();
    });
    await advance(250);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('polls every 30s while the stream is not live', async () => {
    const refresh = vi.fn(async () => {});
    renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    await advance(TOPIC_COMMENTS_POLL_INTERVAL * 2);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('keeps only a 5 min safety poll while the stream is live', async () => {
    push.status = 'live';
    const refresh = vi.fn(async () => {});
    renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    await advance(5 * 60_000 - 1);
    expect(refresh).not.toHaveBeenCalled();
    await advance(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('falls back to the 30s poll as soon as the stream drops', async () => {
    push.status = 'live';
    const refresh = vi.fn(async () => {});
    const { rerender } = renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    await advance(60_000);
    push.status = 'connecting';
    rerender();
    await advance(TOPIC_COMMENTS_POLL_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('backs off after failed reads and resets after a success', async () => {
    const refresh = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValue(undefined);
    renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    await advance(TOPIC_COMMENTS_POLL_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(TOPIC_COMMENTS_POLL_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(1);
    await advance(TOPIC_COMMENTS_POLL_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(2);
    await advance(TOPIC_COMMENTS_POLL_INTERVAL);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('pauses while hidden and reconciles on return', async () => {
    push.visible = false;
    const refresh = vi.fn(async () => {});
    renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    await advance(TOPIC_COMMENTS_POLL_INTERVAL * 3);
    expect(refresh).not.toHaveBeenCalled();

    push.visible = true;
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await advance(0);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stops all work on unmount', async () => {
    const refresh = vi.fn(async () => {});
    const { unmount } = renderHook(() => useTopicCommentEvents('tpc_1', refresh));
    act(() => push.handler?.());
    unmount();
    await advance(TOPIC_COMMENTS_POLL_INTERVAL * 2);
    expect(refresh).not.toHaveBeenCalled();
  });
});
