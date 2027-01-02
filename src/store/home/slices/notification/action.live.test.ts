import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  getTopicsStatus,
  type RealtimeStatus,
  type RealtimeTopic,
  subscribeRealtimeTopic,
  subscribeTopicsStatus,
} from '@/libs/realtime';
import { REALTIME_SAFETY_REFRESH_MS } from '@/libs/realtime/policy';
import { cacheScope, createReplicaState } from '@/libs/replica';
import { setReplicaLivePort } from '@/libs/replica/live';
import { useClientDataSWR } from '@/libs/swr';

import { useHomeStore } from '../../store';
import { homeNotificationSelectors } from './selectors';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

vi.mock('@/libs/swr/useCacheScope', () => ({
  getCacheScope: () => 'user-1:ws-1',
  isScopeTrusted: () => true,
  useCacheScope: () => 'user-1:ws-1',
}));

const swrMutate = vi.fn();

const syncConfig = () => {
  const call = vi
    .mocked(useClientDataSWR)
    .mock.calls.findLast(
      ([key]) => Array.isArray(key) && key[0] === 'replica:sync' && key[1] === 'inboxUnreadCount',
    );
  return call?.[2] as { refreshInterval?: number; refreshWhenHidden?: boolean } | undefined;
};

const livePort = (status: RealtimeStatus) => {
  const topics: RealtimeTopic[] = [];
  const handlers = new Set<() => void>();
  setReplicaLivePort({
    getStatus: () => status,
    subscribe: (topic, handler) => {
      topics.push(topic);
      const run = () => handler({ kind: 'user', topic: 'notifications' } as never);
      handlers.add(run);
      return () => handlers.delete(run);
    },
    subscribeStatus: () => () => {},
  });
  return { topics, notify: () => handlers.forEach((run) => run()) };
};

beforeEach(() => {
  vi.spyOn(cacheScope, 'use').mockReturnValue('user-1:ws-1');
  vi.mocked(useClientDataSWR).mockReturnValue({
    data: undefined,
    error: undefined,
    isValidating: false,
    mutate: swrMutate,
  } as never);
  useHomeStore.setState({ inboxUnreadCountMap: {}, inboxUnreadCountReplica: createReplicaState() });
  swrMutate.mockClear();
});

afterEach(() => {
  setReplicaLivePort({
    getStatus: getTopicsStatus,
    subscribe: subscribeRealtimeTopic,
    subscribeStatus: subscribeTopicsStatus,
  });
  vi.restoreAllMocks();
});

describe('inbox unread count live replica', () => {
  it('polls once a minute while push is off', () => {
    livePort('off');

    renderHook(() => useHomeStore.getState().useFetchInboxUnreadCount(true));

    expect(syncConfig()?.refreshInterval).toBe(60_000);
  });

  it('relaxes to the safety net while push is live and re-reads on an inbox notice', async () => {
    const port = livePort('live');

    renderHook(() => useHomeStore.getState().useFetchInboxUnreadCount(true));

    expect(syncConfig()?.refreshInterval).toBe(REALTIME_SAFETY_REFRESH_MS);
    expect(port.topics).toEqual([{ kind: 'user', topic: 'notifications' }]);

    await act(async () => {
      port.notify();
    });
    expect(swrMutate).toHaveBeenCalled();
  });

  it('stays idle when disabled and reads the stored count through the selector', () => {
    livePort('live');
    useHomeStore.setState({ inboxUnreadCountMap: { unread: 4 } });

    renderHook(() => useHomeStore.getState().useFetchInboxUnreadCount(false));

    expect(syncConfig()).toBeUndefined();
    expect(homeNotificationSelectors.inboxUnreadCount(useHomeStore.getState())).toBe(4);
  });
});
