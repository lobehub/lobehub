import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useUserStore } from '@/store/user';

import { useShowContextUsage } from './useShowContextUsage';

describe('useShowContextUsage', () => {
  it.each([
    [undefined, 500, false],
    [undefined, 501, true],
    [false, 500, false],
    [true, 0, true],
    [true, 10, true],
  ])('with the Lab preference %s and %i of 1000 tokens used, shown: %s', (lab, used, shown) => {
    useUserStore.setState((s) => ({
      preference: { ...s.preference, lab: { showContextUsage: lab } },
    }));

    expect(renderHook(() => useShowContextUsage(used, 1000)).result.current).toBe(shown);
  });
});
