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

import type { MentionNotificationRow } from './mentionNotification';
import { MENTION_POLL_INTERVAL, useMentionNotifierStore, useUnreadMentions } from './store';

vi.mock('@/libs/swr', () => ({
  mutate: vi.fn().mockResolvedValue(undefined),
  useClientDataSWR: vi.fn(),
}));

vi.mock('@/libs/swr/useCacheScope', () => ({
  getCacheScope: () => 'user-1:ws-1',
  isScopeTrusted: () => true,
  useCacheScope: () => 'user-1:ws-1',
}));

vi.mock('@/services/notification', () => ({
  notificationService: { list: vi.fn() },
}));

const swrMutate = vi.fn();

const syncConfig = () => {
  const call = vi
    .mocked(useClientDataSWR)
    .mock.calls.findLast(
      ([key]) => Array.isArray(key) && key[0] === 'replica:sync' && key[1] === 'unreadMentions',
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

const rows = [{ createdAt: new Date(0), id: 'n1' }] as MentionNotificationRow[];

beforeEach(() => {
  vi.spyOn(cacheScope, 'use').mockReturnValue('user-1:ws-1');
  vi.mocked(useClientDataSWR).mockReturnValue({
    data: undefined,
    error: undefined,
    isValidating: false,
    mutate: swrMutate,
  } as never);
  useMentionNotifierStore.setState({
    unreadMentionsMap: {},
    unreadMentionsReplica: createReplicaState(),
  });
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

describe('unread mentions live replica', () => {
  it('polls every 30s while push is off, even while hidden', () => {
    livePort('off');

    renderHook(() => useUnreadMentions(true));

    expect(syncConfig()?.refreshInterval).toBe(MENTION_POLL_INTERVAL);
    expect(syncConfig()?.refreshWhenHidden).toBe(true);
  });

  it('relaxes to the safety net while push is live and re-reads on an inbox notice', async () => {
    const port = livePort('live');

    renderHook(() => useUnreadMentions(true));

    expect(syncConfig()?.refreshInterval).toBe(REALTIME_SAFETY_REFRESH_MS);
    expect(port.topics).toEqual([{ kind: 'user', topic: 'notifications' }]);

    await act(async () => {
      port.notify();
    });
    expect(swrMutate).toHaveBeenCalled();
  });

  it('stays idle when disabled', () => {
    livePort('live');

    const { result } = renderHook(() => useUnreadMentions(false));

    expect(syncConfig()).toBeUndefined();
    expect(result.current).toBeUndefined();
  });

  it('returns the rows stored for the scope', () => {
    livePort('off');
    useMentionNotifierStore.setState({ unreadMentionsMap: { 'user-1:ws-1': rows } });

    const { result } = renderHook(() => useUnreadMentions(true));

    expect(result.current).toBe(rows);
  });

  it('does not return rows stored under another scope', () => {
    livePort('off');
    useMentionNotifierStore.setState({ unreadMentionsMap: { 'user-2:ws-2': rows } });

    const { result } = renderHook(() => useUnreadMentions(true));

    expect(result.current).toBeUndefined();
  });
});
