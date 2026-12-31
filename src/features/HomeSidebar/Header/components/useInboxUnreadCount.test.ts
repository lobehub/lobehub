import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useInboxUnreadCount } from './useInboxUnreadCount';

const mocks = vi.hoisted(() => ({
  fetchCount: vi.fn(),
  state: {
    enableBusinessFeatures: true,
    isSignedIn: false,
    unreadCount: 0,
  },
}));

vi.mock('@/store/home', () => ({
  useHomeStore: (
    selector: (state: {
      unreadCount: number;
      useFetchInboxUnreadCount: typeof mocks.fetchCount;
    }) => unknown,
  ) =>
    selector({ unreadCount: mocks.state.unreadCount, useFetchInboxUnreadCount: mocks.fetchCount }),
}));

vi.mock('@/store/home/selectors', () => ({
  homeNotificationSelectors: {
    inboxUnreadCount: (state: { unreadCount: number }) => state.unreadCount,
  },
}));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: {
    enableBusinessFeatures: (state: { enableBusinessFeatures: boolean }) =>
      state.enableBusinessFeatures,
  },
  useServerConfigStore: (selector: (state: { enableBusinessFeatures: boolean }) => boolean) =>
    selector({ enableBusinessFeatures: mocks.state.enableBusinessFeatures }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: { isSignedIn: boolean }) => boolean) =>
    selector({ isSignedIn: mocks.state.isSignedIn }),
}));

vi.mock('@/store/user/selectors', () => ({
  authSelectors: { isLogin: (state: { isSignedIn: boolean }) => state.isSignedIn },
}));

beforeEach(() => {
  mocks.fetchCount.mockClear();
  mocks.state.enableBusinessFeatures = true;
  mocks.state.isSignedIn = false;
  mocks.state.unreadCount = 0;
});

describe('useInboxUnreadCount', () => {
  it('does not request unread count before login', () => {
    const { result } = renderHook(() => useInboxUnreadCount());

    expect(result.current.enabled).toBe(false);
    expect(mocks.fetchCount).toHaveBeenCalledWith(false);
    expect(result.current.unreadCount).toBe(0);
  });

  it('reads the live unread count once business features are enabled and the user is logged in', () => {
    mocks.state.isSignedIn = true;
    mocks.state.unreadCount = 7;

    const { result } = renderHook(() => useInboxUnreadCount());

    expect(result.current.enabled).toBe(true);
    expect(mocks.fetchCount).toHaveBeenCalledWith(true);
    expect(result.current.unreadCount).toBe(7);
  });

  it('stays idle when business features are off', () => {
    mocks.state.isSignedIn = true;
    mocks.state.enableBusinessFeatures = false;

    const { result } = renderHook(() => useInboxUnreadCount());

    expect(result.current.enabled).toBe(false);
    expect(mocks.fetchCount).toHaveBeenCalledWith(false);
  });
});
