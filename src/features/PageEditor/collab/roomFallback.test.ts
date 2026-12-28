import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  markRoomUnreadable,
  MAX_ROOM_RESETS,
  noteRoomReset,
  resetRoomFallbacks,
  useRoomUnreadable,
} from './roomFallback';

describe('room fallback', () => {
  beforeEach(() => resetRoomFallbacks());

  it('lets a page start over a few times, then keeps it on its stored body for the session', () => {
    for (let reset = 0; reset < MAX_ROOM_RESETS; reset++) expect(noteRoomReset('doc_1')).toBe(true);

    expect(noteRoomReset('doc_1')).toBe(false);
    expect(renderHook(() => useRoomUnreadable('doc_1')).result.current).toBe(true);
    // Another page keeps its own count.
    expect(noteRoomReset('doc_2')).toBe(true);
  });

  it('tells a mounted page when its room turned out unreadable', () => {
    const { result } = renderHook(() => useRoomUnreadable('doc_1'));
    expect(result.current).toBe(false);

    act(() => markRoomUnreadable('doc_1'));

    expect(result.current).toBe(true);
  });
});
