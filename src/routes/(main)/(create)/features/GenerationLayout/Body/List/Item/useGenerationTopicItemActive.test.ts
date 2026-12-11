import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { shallow } from 'zustand/shallow';
import { createWithEqualityFn } from 'zustand/traditional';

import { useGenerationTopicItemActive } from './useGenerationTopicItemActive';

/**
 * Regression for issue #24074: switching the active topic must notify only the
 * rows whose active flag flipped — previously and newly selected — not every
 * mounted row. The hook reads a boolean through the store's `shallow`
 * equality, so an unchanged `false` must never wake its row.
 */

const createState = () =>
  createWithEqualityFn<{
    activeGenerationTopicId: string | null;
    switchTo: (id: string) => void;
  }>(
    subscribeWithSelector((set) => ({
      activeGenerationTopicId: 'topic-a',
      switchTo: (id) => set({ activeGenerationTopicId: id }),
    })),
    shallow,
  );

const activeSelector = (topicId: string) => (state: { activeGenerationTopicId: string | null }) =>
  state.activeGenerationTopicId === topicId;

describe('useGenerationTopicItemActive', () => {
  it('flags only the active topic', () => {
    const store = createState();
    const { result, rerender } = renderHook(
      ({ topicId }: { topicId: string }) =>
        useGenerationTopicItemActive(
          store as unknown as (selector: (state: never) => never) => never,
          topicId,
        ),
      { initialProps: { topicId: 'topic-a' } },
    );

    expect(result.current).toBe(true);

    rerender({ topicId: 'topic-b' });
    expect(result.current).toBe(false);
  });

  it('a switch wakes the previously and newly selected rows, not the untouched ones', () => {
    const store = createState();

    // Mirror what the hook does per row: selector through the store's
    // equality. subscribeWithSelector is on the image store, so this is the
    // notification path a mounted row's boolean subscription rides on.
    const wakeA = vi.fn();
    const wakeB = vi.fn();
    const wakeC = vi.fn();
    const unsubs = [
      store.subscribe(activeSelector('topic-a'), wakeA),
      store.subscribe(activeSelector('topic-b'), wakeB),
      store.subscribe(activeSelector('topic-c'), wakeC),
    ];

    act(() => store.getState().switchTo('topic-b'));

    expect(wakeA).toHaveBeenCalledTimes(1); // true → false
    expect(wakeB).toHaveBeenCalledTimes(1); // false → true
    expect(wakeC).toHaveBeenCalledTimes(0); // false → false (silent — the fix)

    for (const unsub of unsubs) unsub();
  });
});
