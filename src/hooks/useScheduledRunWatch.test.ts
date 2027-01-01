import { act, renderHook } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  handler: undefined as (() => unknown) | undefined,
  status: 'off' as 'connecting' | 'live' | 'off',
  sync: vi.fn(async () => {}),
  topic: { metadata: { scheduledRun: { runAt: new Date(0).toISOString() } }, status: 'scheduled' },
  topicFilter: undefined as unknown,
}));

vi.mock('@/libs/realtime', async () => {
  const { liveRefreshInterval, RUN_LIVE_REFRESH_MS } = await import('@/libs/realtime/policy');
  return {
    liveRefreshInterval,
    RUN_LIVE_REFRESH_MS,
    useRealtimeStatus: () => mocks.status,
    useRealtimeTopic: (topic: unknown, handler: () => unknown) => {
      mocks.topicFilter = topic;
      mocks.handler = topic ? handler : undefined;
    },
  };
});
vi.mock('@/store/chat', () => {
  const state = { syncScheduledTopicRun: mocks.sync };
  const useChatStore = (selector: (s: unknown) => unknown) => selector(state);
  useChatStore.getState = () => state;
  return { useChatStore };
});
vi.mock('@/store/chat/selectors', () => ({
  topicSelectors: { getTopicById: () => () => mocks.topic },
}));

const { useScheduledRunWatch } = await import('./useScheduledRunWatch');

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, {
    children,
    value: {
      dedupingInterval: 0,
      isOnline: () => true,
      isVisible: () => true,
      provider: () => new Map(),
    },
  });
const tick = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('useScheduledRunWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.status = 'off';
    mocks.topic = {
      metadata: { scheduledRun: { runAt: new Date(0).toISOString() } },
      status: 'scheduled',
    };
    mocks.sync.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('polls a due run every 30s without push', async () => {
    renderHook(() => useScheduledRunWatch('t1'), { wrapper });
    await tick(0);
    const afterMount = mocks.sync.mock.calls.length;
    await tick(30_000);
    expect(mocks.sync.mock.calls.length).toBe(afterMount + 1);
  });

  // Regression: a due scheduled run was only noticed on the next 30s poll even though the run's
  // start is announced on the gateway socket.
  it('syncs on the run starting and relaxes the poll while push is live', async () => {
    mocks.status = 'live';
    renderHook(() => useScheduledRunWatch('t1'), { wrapper });
    await tick(0);
    expect(mocks.topicFilter).toEqual({ kind: 'operation', topicId: 't1' });
    const afterMount = mocks.sync.mock.calls.length;

    await tick(30_000);
    expect(mocks.sync.mock.calls.length).toBe(afterMount);

    await act(async () => {
      await mocks.handler?.();
    });
    expect(mocks.sync.mock.calls.length).toBe(afterMount + 1);
  });

  it('polls briskly while a waiting_run_slot topic is claimed or carrying runningOperation', async () => {
    mocks.status = 'live';
    mocks.topic = {
      metadata: {
        runningOperation: { assistantMessageId: 'a1', operationId: 'op-1' },
        scheduledRun: {
          claim: {
            claimedAt: new Date(0).toISOString(),
            expiresAt: new Date(60_000).toISOString(),
            id: 'c1',
          },
          kind: 'waiting_run_slot',
          runAt: new Date(0).toISOString(),
        },
      },
      status: 'scheduled',
    } as any;

    renderHook(() => useScheduledRunWatch('t1'), { wrapper });
    await tick(0);
    const afterMount = mocks.sync.mock.calls.length;
    await tick(1500);
    expect(mocks.sync.mock.calls.length).toBe(afterMount + 1);
  });
});
