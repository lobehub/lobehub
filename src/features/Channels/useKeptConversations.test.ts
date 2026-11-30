import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  keepConversation,
  type KeptConversations,
  NO_KEPT_CONVERSATIONS,
  useKeptConversations,
} from './useKeptConversations';

const visit = (ids: string[], max = 3) =>
  ids.reduce<KeptConversations>(
    (kept, id) => keepConversation(kept, id, max),
    NO_KEPT_CONVERSATIONS,
  );

describe('keepConversation', () => {
  it('keeps every Channel opened, in the order first opened', () => {
    expect(visit(['a', 'b', 'c']).slots).toEqual(['a', 'b', 'c']);
  });

  it('does not move a kept conversation when it is opened again', () => {
    expect(visit(['a', 'b', 'c', 'a', 'b']).slots).toEqual(['a', 'b', 'c']);
  });

  it('replaces the least recently opened one in its own slot once full', () => {
    // `b` was opened before `c` and `a`, so `d` takes its slot; the others stay where they are.
    expect(visit(['a', 'b', 'c', 'a', 'd'])).toEqual({
      recent: ['d', 'a', 'c'],
      slots: ['a', 'd', 'c'],
    });
  });

  it('returns the same state when the open Channel is opened again', () => {
    const kept = visit(['a', 'b']);
    expect(keepConversation(kept, 'b', 3)).toBe(kept);
  });
});

describe('useKeptConversations', () => {
  it('keeps the Channels opened in this scope', () => {
    const { rerender, result } = renderHook(({ id }) => useKeptConversations(id, 'scope'), {
      initialProps: { id: 'a' },
    });
    rerender({ id: 'b' });
    rerender({ id: 'a' });
    expect(result.current).toEqual(['a', 'b']);
  });

  it('starts over in a new cache scope', () => {
    const { rerender, result } = renderHook(({ id, scope }) => useKeptConversations(id, scope), {
      initialProps: { id: 'a', scope: 'personal' },
    });
    rerender({ id: 'b', scope: 'personal' });
    rerender({ id: 'c', scope: 'workspace' });
    expect(result.current).toEqual(['c']);
  });

  it('keeps nothing for a missing Channel', () => {
    const { result } = renderHook(() => useKeptConversations(undefined, 'scope'));
    expect(result.current).toEqual([]);
  });
});
