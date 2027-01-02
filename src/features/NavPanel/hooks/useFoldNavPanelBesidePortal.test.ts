/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import {
  NAV_PANEL_AUTO_FOLD_MEDIA_QUERY,
  useFoldNavPanelBesidePortal,
} from './useFoldNavPanelBesidePortal';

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
    media: NAV_PANEL_AUTO_FOLD_MEDIA_QUERY,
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

const showLeftPanel = () => systemStatusSelectors.showLeftPanel(useGlobalStore.getState());
const isOverlay = () => systemStatusSelectors.isNavPanelOverlay(useGlobalStore.getState());
const isFloating = () => systemStatusSelectors.isNavPanelFloating(useGlobalStore.getState());

const resetNavPanelState = (persistedShowLeftPanel = true) => {
  useGlobalStore.setState((s) => ({
    isStatusInit: true,
    navPanelFoldOwners: [],
    navPanelOverride: undefined,
    status: { ...s.status, showLeftPanel: persistedShowLeftPanel },
  }));
};

describe('useFoldNavPanelBesidePortal', () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    act(() => resetNavPanelState(true));
  });

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: originalMatchMedia,
      writable: true,
    });
  });

  it('folds the left panel on viewports below 1680px without mutating persisted preference, and restores on close', () => {
    stubMatchMedia(true);

    const { rerender } = renderHook(({ open }) => useFoldNavPanelBesidePortal(open), {
      initialProps: { open: false },
    });

    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);

    rerender({ open: true });
    expect(showLeftPanel()).toBe(false);
    expect(isOverlay()).toBe(false);
    expect(isFloating()).toBe(true);
    // Persisted preference must remain untouched across refresh/crash.
    expect(useGlobalStore.getState().status.showLeftPanel).toBe(true);

    rerender({ open: false });
    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);
    expect(isOverlay()).toBe(false);
  });

  it('keeps a manually collapsed left panel hidden after the portal closes', () => {
    stubMatchMedia(true);
    act(() => resetNavPanelState(false));

    const { rerender } = renderHook(({ open }) => useFoldNavPanelBesidePortal(open), {
      initialProps: { open: false },
    });

    rerender({ open: true });
    expect(showLeftPanel()).toBe(false);

    rerender({ open: false });
    expect(showLeftPanel()).toBe(false);
    expect(useGlobalStore.getState().status.showLeftPanel).toBe(false);
  });

  it('keeps the left panel docked on ultrawide viewports (>= 1680px) and reacts to breakpoint crossings', () => {
    const { setMatches } = stubMatchMedia(false);

    renderHook(() => useFoldNavPanelBesidePortal(true));
    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);
    expect(isOverlay()).toBe(false);

    // Narrowing below 1680px while portal is open folds the nav panel.
    act(() => setMatches(true));
    expect(showLeftPanel()).toBe(false);
    expect(isFloating()).toBe(true);

    // Widening back to >= 1680px restores the docked nav panel.
    act(() => setMatches(false));
    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);
  });

  it('reopens the left panel as a floating overlay when manually toggled while portal is open', () => {
    stubMatchMedia(true);

    const { rerender } = renderHook(({ open }) => useFoldNavPanelBesidePortal(open), {
      initialProps: { open: true },
    });

    expect(showLeftPanel()).toBe(false);
    expect(isOverlay()).toBe(false);
    expect(isFloating()).toBe(true);

    // User manually opens the nav panel while the editor is open -> overlay mode.
    act(() => useGlobalStore.getState().toggleLeftPanel());
    expect(showLeftPanel()).toBe(true);
    expect(isOverlay()).toBe(true);
    expect(isFloating()).toBe(true);
    expect(useGlobalStore.getState().status.showLeftPanel).toBe(true);

    // User dismisses the overlay -> stays folded & floating without squeezing conversation.
    act(() => useGlobalStore.getState().toggleLeftPanel(false));
    expect(showLeftPanel()).toBe(false);
    expect(isOverlay()).toBe(false);
    expect(isFloating()).toBe(true);

    // Portal closes -> returns to docked state using persisted preference.
    rerender({ open: false });
    expect(showLeftPanel()).toBe(true);
    expect(isOverlay()).toBe(false);
    expect(isFloating()).toBe(false);
  });

  it('restores the left panel when unmounting while a portal is still open', () => {
    stubMatchMedia(true);

    const { unmount } = renderHook(() => useFoldNavPanelBesidePortal(true));
    expect(showLeftPanel()).toBe(false);

    unmount();
    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);
  });

  it('keeps the panel folded until every concurrent owner releases its fold lock', () => {
    stubMatchMedia(true);

    const first = renderHook(() => useFoldNavPanelBesidePortal(true));
    const second = renderHook(() => useFoldNavPanelBesidePortal(true));

    expect(showLeftPanel()).toBe(false);

    first.unmount();
    expect(showLeftPanel()).toBe(false);
    expect(isFloating()).toBe(true);

    second.unmount();
    expect(showLeftPanel()).toBe(true);
    expect(isFloating()).toBe(false);
  });
});
