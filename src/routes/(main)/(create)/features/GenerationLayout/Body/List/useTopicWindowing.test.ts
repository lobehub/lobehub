import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TOPIC_WINDOW_BATCH, useTopicWindowing } from './useTopicWindowing';

let trigger: () => void;

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        trigger = () =>
          callback([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
      observe() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useTopicWindowing', () => {
  it('shows every topic when windowing is disabled', () => {
    const { result } = renderHook(() => useTopicWindowing(3000, false));
    expect(result.current.count).toBe(3000);
    expect(result.current.hasMore).toBe(false);
  });

  it('starts with one batch and reveals the next when the sentinel scrolls into view', () => {
    const { result } = renderHook(() => useTopicWindowing(3000, true));
    expect(result.current.count).toBe(TOPIC_WINDOW_BATCH);
    expect(result.current.hasMore).toBe(true);

    act(() => result.current.sentinelRef(document.createElement('div')));
    act(() => trigger());
    expect(result.current.count).toBe(TOPIC_WINDOW_BATCH * 2);
  });

  it('never reveals more topics than exist', () => {
    const { result } = renderHook(() => useTopicWindowing(TOPIC_WINDOW_BATCH + 5, true));
    act(() => result.current.sentinelRef(document.createElement('div')));
    act(() => trigger());
    expect(result.current.count).toBe(TOPIC_WINDOW_BATCH + 5);
    expect(result.current.hasMore).toBe(false);
  });
});
