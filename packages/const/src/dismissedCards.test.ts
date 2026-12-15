import { describe, expect, it } from 'vitest';

import { MAX_DISMISSED_CARDS, mergeDismissedCards } from './dismissedCards';

describe('mergeDismissedCards', () => {
  it('adds new keys once, newest last', () => {
    expect(mergeDismissedCards(['a'], ['b', 'a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('returns the same list when nothing is new', () => {
    const current = ['a', 'b'];
    expect(mergeDismissedCards(current, ['a'])).toBe(current);
  });

  it('drops the oldest keys past the cap', () => {
    const full = Array.from({ length: MAX_DISMISSED_CARDS }, (_, i) => `k${i}`);
    const next = mergeDismissedCards(full, ['new']);
    expect(next).toHaveLength(MAX_DISMISSED_CARDS);
    expect(next[0]).toBe('k1');
    expect(next.at(-1)).toBe('new');
  });
});
