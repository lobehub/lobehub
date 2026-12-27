import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  isNearListEnd,
  LOAD_MORE_THRESHOLD_PX,
  useAutoLoadMoreTopics,
} from './useAutoLoadMoreTopics';

interface MockTopicState {
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMoreError?: unknown;
  loadMoreTopics: () => Promise<void>;
}

const state = vi.hoisted(() => ({ current: {} as MockTopicState }));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: MockTopicState) => unknown) => selector(state.current),
}));

vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: {
    hasMoreTopics: (s: MockTopicState) => s.hasMore,
    isLoadingMoreTopics: (s: MockTopicState) => s.isLoadingMore,
    loadMoreTopicsError: (s: MockTopicState) => s.loadMoreError,
  },
}));

const createList = (metrics: { scrollOffset: number; scrollSize: number; viewportSize: number }) =>
  ({ current: metrics }) as any;

describe('isNearListEnd', () => {
  it('treats an unfilled viewport as reaching the end', () => {
    expect(isNearListEnd({ scrollOffset: 0, scrollSize: 200, viewportSize: 600 })).toBe(true);
  });

  it('is true within the threshold of the bottom', () => {
    expect(
      isNearListEnd({
        scrollOffset: 2000 - 600 - LOAD_MORE_THRESHOLD_PX + 1,
        scrollSize: 2000,
        viewportSize: 600,
      }),
    ).toBe(true);
  });

  it('is false when the bottom is far away', () => {
    expect(isNearListEnd({ scrollOffset: 0, scrollSize: 5000, viewportSize: 600 })).toBe(false);
  });

  it('is false before the viewport is measured', () => {
    expect(isNearListEnd({ scrollOffset: 0, scrollSize: 0, viewportSize: 0 })).toBe(false);
  });
});

describe('useAutoLoadMoreTopics', () => {
  let loadMoreTopics: ReturnType<typeof vi.fn<() => Promise<void>>>;

  beforeEach(() => {
    loadMoreTopics = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    state.current = { hasMore: true, isLoadingMore: false, loadMoreTopics };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('fills an unfilled viewport on open regardless of page size', async () => {
    const listRef = createList({ scrollOffset: 0, scrollSize: 360, viewportSize: 800 });

    renderHook(() => useAutoLoadMoreTopics({ count: 10, enabled: true, listRef }));

    await waitFor(() => expect(loadMoreTopics).toHaveBeenCalledTimes(1));
  });

  it('keeps paging after a page that added no new rows', async () => {
    const listRef = createList({ scrollOffset: 0, scrollSize: 360, viewportSize: 800 });

    const { rerender } = renderHook(() =>
      useAutoLoadMoreTopics({ count: 10, enabled: true, listRef }),
    );
    await waitFor(() => expect(loadMoreTopics).toHaveBeenCalledTimes(1));

    // The load runs, then settles with the same row count (all rows deduped).
    state.current = { ...state.current, isLoadingMore: true };
    rerender();
    state.current = { ...state.current, isLoadingMore: false };
    rerender();

    await waitFor(() => expect(loadMoreTopics).toHaveBeenCalledTimes(2));
  });

  it('waits for the scroll position when the viewport is already filled', async () => {
    const listRef = createList({ scrollOffset: 0, scrollSize: 5000, viewportSize: 800 });

    const { result } = renderHook(() =>
      useAutoLoadMoreTopics({ count: 100, enabled: true, listRef }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(loadMoreTopics).not.toHaveBeenCalled();

    listRef.current.scrollOffset = 5000 - 800;
    result.current();
    expect(loadMoreTopics).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['disabled', { enabled: false }],
    ['no more pages', { hasMore: false }],
    ['a load in flight', { isLoadingMore: true }],
    ['a failed load', { loadMoreError: new Error('boom') }],
  ])('does not load with %s', async (_, override) => {
    const { enabled = true, ...storeOverride } = override as { enabled?: boolean };
    state.current = { ...state.current, ...storeOverride };
    const listRef = createList({ scrollOffset: 0, scrollSize: 100, viewportSize: 800 });

    const { result } = renderHook(() => useAutoLoadMoreTopics({ count: 3, enabled, listRef }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    result.current();

    expect(loadMoreTopics).not.toHaveBeenCalled();
  });
});
