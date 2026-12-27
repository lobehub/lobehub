import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { REALTIME_SAFETY_REFRESH_MS } from '@/libs/realtime/policy';
import { inboxKeys } from '@/libs/swr/keys';

import {
  INBOX_UNREAD_COUNT_DEDUPING_INTERVAL,
  INBOX_UNREAD_COUNT_REFRESH_INTERVAL,
  useInboxUnreadCount,
} from './useInboxUnreadCount';

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  realtime: {
    handler: undefined as (() => void) | undefined,
    status: 'off' as 'connecting' | 'live' | 'off',
    topic: undefined as unknown,
  },
  state: {
    enableBusinessFeatures: true,
    isSignedIn: false,
  },
  useClientPollingSWR: vi.fn(() => ({ data: undefined, mutate: mocks.mutate })),
}));

vi.mock('@/libs/realtime', async () => {
  const { liveRefreshInterval } = await import('@/libs/realtime/policy');
  return {
    liveRefreshInterval,
    useRealtimeStatus: () => mocks.realtime.status,
    useRealtimeTopic: (topic: unknown, handler: () => void) => {
      mocks.realtime.topic = topic;
      mocks.realtime.handler = handler;
    },
  };
});

vi.mock('@/libs/swr', () => ({
  useClientPollingSWR: mocks.useClientPollingSWR,
}));

vi.mock('@/services/notification', () => ({
  notificationService: {
    getUnreadCount: vi.fn(),
  },
}));

vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: {
    enableBusinessFeatures: (state: { serverConfig: { enableBusinessFeatures: boolean } }) =>
      state.serverConfig.enableBusinessFeatures,
  },
  useServerConfigStore: (
    selector: (state: { serverConfig: { enableBusinessFeatures: boolean } }) => boolean,
  ) => selector({ serverConfig: { enableBusinessFeatures: mocks.state.enableBusinessFeatures } }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: { isSignedIn: boolean }) => boolean) =>
    selector({ isSignedIn: mocks.state.isSignedIn }),
}));

vi.mock('@/store/user/selectors', () => ({
  authSelectors: {
    isLogin: (state: { isSignedIn: boolean }) => state.isSignedIn,
  },
}));

beforeEach(() => {
  mocks.state.enableBusinessFeatures = true;
  mocks.state.isSignedIn = false;
  mocks.realtime.status = 'off';
  mocks.realtime.topic = undefined;
  mocks.realtime.handler = undefined;
  mocks.mutate.mockClear();
  mocks.useClientPollingSWR.mockClear();
  mocks.useClientPollingSWR.mockReturnValue({ data: undefined, mutate: mocks.mutate });
});

describe('useInboxUnreadCount', () => {
  it('does not request unread count before login', () => {
    const { result } = renderHook(() => useInboxUnreadCount());

    expect(result.current.enabled).toBe(false);
    expect(mocks.useClientPollingSWR).toHaveBeenCalledWith(null, expect.any(Function), {
      dedupingInterval: INBOX_UNREAD_COUNT_DEDUPING_INTERVAL,
      refreshInterval: INBOX_UNREAD_COUNT_REFRESH_INTERVAL,
    });
  });

  it('requests unread count when business features are enabled and user is logged in', () => {
    mocks.state.isSignedIn = true;

    const { result } = renderHook(() => useInboxUnreadCount());

    expect(result.current.enabled).toBe(true);
    expect(mocks.useClientPollingSWR).toHaveBeenCalledWith(
      inboxKeys.unreadCount(null),
      expect.any(Function),
      {
        dedupingInterval: INBOX_UNREAD_COUNT_DEDUPING_INTERVAL,
        refreshInterval: INBOX_UNREAD_COUNT_REFRESH_INTERVAL,
      },
    );
  });

  it('polls unread count once per minute while deduping repeated requests', () => {
    expect(INBOX_UNREAD_COUNT_REFRESH_INTERVAL).toBe(60_000);
    expect(INBOX_UNREAD_COUNT_DEDUPING_INTERVAL).toBe(30_000);
    expect(INBOX_UNREAD_COUNT_REFRESH_INTERVAL).toBeGreaterThan(
      INBOX_UNREAD_COUNT_DEDUPING_INTERVAL,
    );
  });

  // Regression: the bell polled every minute even though inbox changes can be pushed.
  it('relaxes the poll while push is live and re-reads on an inbox notice', () => {
    mocks.state.isSignedIn = true;
    mocks.realtime.status = 'live';

    renderHook(() => useInboxUnreadCount());

    const options = (mocks.useClientPollingSWR.mock.calls.at(-1) as unknown[])[2] as {
      refreshInterval: number;
    };
    expect(options.refreshInterval).toBe(REALTIME_SAFETY_REFRESH_MS);
    expect(mocks.realtime.topic).toEqual({ kind: 'user', topic: 'notifications' });

    mocks.realtime.handler?.();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
  });

  it('does not listen before login', () => {
    renderHook(() => useInboxUnreadCount());
    expect(mocks.realtime.topic).toBeNull();
  });
});
