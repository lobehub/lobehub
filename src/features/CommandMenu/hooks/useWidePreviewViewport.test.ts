import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PREVIEW_NARROW_MEDIA_QUERY, useIsPreviewViewportWide } from './useWidePreviewViewport';

const stubMatchMedia = (initialMatches: boolean) => {
  let matches = initialMatches;
  const listeners = new Set<() => void>();
  const mql = {
    addEventListener: vi.fn((event: string, listener: () => void) => {
      if (event === 'change') listeners.add(listener);
    }),
    get matches() {
      return matches;
    },
    media: PREVIEW_NARROW_MEDIA_QUERY,
    removeEventListener: vi.fn((event: string, listener: () => void) => {
      if (event === 'change') listeners.delete(listener);
    }),
  };

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => mql),
    writable: true,
  });

  return {
    mql,
    setMatches: (next: boolean) => {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
};

describe('useIsPreviewViewportWide', () => {
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: originalMatchMedia,
      writable: true,
    });
  });

  it('returns true for wide viewports and false for narrow viewports', () => {
    stubMatchMedia(false);
    const wide = renderHook(() => useIsPreviewViewportWide());
    expect(wide.result.current).toBe(true);
    wide.unmount();

    stubMatchMedia(true);
    const narrow = renderHook(() => useIsPreviewViewportWide());
    expect(narrow.result.current).toBe(false);
    narrow.unmount();
  });

  it('updates reactively when matchMedia emits a change event', () => {
    const { mql, setMatches } = stubMatchMedia(false);
    const { result, unmount } = renderHook(() => useIsPreviewViewportWide());

    expect(result.current).toBe(true);

    act(() => {
      setMatches(true);
    });

    expect(result.current).toBe(false);

    act(() => {
      setMatches(false);
    });

    expect(result.current).toBe(true);

    unmount();
    expect(mql.removeEventListener).toHaveBeenCalledTimes(1);
  });
});
