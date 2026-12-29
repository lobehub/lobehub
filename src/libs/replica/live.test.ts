import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeStatus, RealtimeTopic } from '@/libs/realtime/hub';

import type { ReplicaLiveOptions, ReplicaLivePort } from './live';

const realtime = {
  handlers: [] as Array<{ handler: (event: never) => unknown; topic: RealtimeTopic }>,
  status: 'off' as RealtimeStatus,
  statusListeners: new Set<() => void>(),
  statusTopics: [] as unknown[],
};

vi.mock('@/libs/realtime', () => ({}));

const { createLiveWrites, setReplicaLivePort, withLive } = await import('./live');
type LiveOptions = ReplicaLiveOptions<string, { running: boolean }>;

const fakePort: ReplicaLivePort = {
  getStatus: (topics) => {
    realtime.statusTopics = [...topics];
    return realtime.status;
  },
  subscribe: (topic, handler) => {
    const entry = { handler: handler as never, topic };
    realtime.handlers.push(entry);
    return () => {
      realtime.handlers = realtime.handlers.filter((e) => e !== entry);
    };
  },
  subscribeStatus: (_topics, listener) => {
    realtime.statusListeners.add(listener);
    return () => {
      realtime.statusListeners.delete(listener);
    };
  },
};
setReplicaLivePort(fakePort);

const setStatus = (status: RealtimeStatus) => {
  realtime.status = status;
  realtime.statusListeners.forEach((listener) => listener());
};

const subscribedTopics = () => realtime.handlers.map((entry) => entry.topic);

interface Store {
  map: Record<string, { running: boolean } | undefined>;
}

const GOALS: RealtimeTopic = { kind: 'user', topic: 'goals' };
const RUN: RealtimeTopic = { kind: 'operation' };

const setup = (live: LiveOptions) => {
  const state: Store = { map: {} };
  const writes = createLiveWrites();
  const useSync = vi.fn(
    (_params: string | null | undefined, _options?: Record<string, unknown>) => ({
      error: undefined,
      isHydrated: true,
      isValidating: false,
      revalidate: vi.fn(async () => {}),
    }),
  );
  const slice = withLive<{ useSync: typeof useSync }, Store, string, { running: boolean }>(
    { useSync },
    {
      get: () => state,
      live,
      resource: { key: (id: string) => id } as never,
      view: { get: (s: Store, key: string) => s.map[key] } as never,
      writes,
    },
  );
  const write = (key: string, value: { running: boolean } | undefined) => {
    state.map = { ...state.map, [key]: value };
    writes.notify();
  };
  return { slice, useSync, write };
};

const lastSchedule = (useSync: ReturnType<typeof setup>['useSync']) =>
  useSync.mock.calls.at(-1)![1] as Record<string, unknown>;

describe('withLive', () => {
  beforeEach(() => {
    realtime.handlers = [];
    realtime.status = 'off';
    realtime.statusListeners.clear();
    realtime.statusTopics = [];
  });

  it('polls at the fallback without push and at the safety net while push is live', () => {
    const { slice, useSync } = setup({ fallbackMs: 5000, topics: [GOALS] });
    const { rerender } = renderHook(() => slice.useSync('g1'));
    expect(lastSchedule(useSync).refreshInterval).toBe(5000);

    act(() => setStatus('live'));
    rerender();
    expect(lastSchedule(useSync).refreshInterval).toBe(5 * 60_000);
  });

  it('uses the run safety net when a run topic is listed, and honours liveMs', () => {
    const run = setup({ fallbackMs: 5000, topics: [RUN] });
    act(() => setStatus('live'));
    renderHook(() => run.slice.useSync('g1'));
    expect(lastSchedule(run.useSync).refreshInterval).toBe(60_000);

    const fixed = setup({ fallbackMs: 10_000, liveMs: 10_000, topics: [RUN] });
    renderHook(() => fixed.slice.useSync('t1'));
    expect(lastSchedule(fixed.useSync).refreshInterval).toBe(10_000);
  });

  it('stops polling while inactive but keeps listening, and resumes when the data turns active', () => {
    const { slice, useSync, write } = setup({
      activeWhile: (data) => data?.running === true,
      fallbackMs: 5000,
      topics: [GOALS],
    });
    renderHook(() => slice.useSync('g1'));
    expect(lastSchedule(useSync).refreshInterval).toBe(0);
    expect(subscribedTopics()).toEqual([GOALS]);

    act(() => write('g1', { running: true }));
    expect(lastSchedule(useSync).refreshInterval).toBe(5000);
  });

  it('polls at idleFallbackMs while inactive without push', () => {
    const { slice, useSync } = setup({
      activeWhile: () => false,
      fallbackMs: 30_000,
      idleFallbackMs: 180_000,
      topics: [GOALS],
    });
    renderHook(() => slice.useSync('g1'));
    expect(lastSchedule(useSync).refreshInterval).toBe(180_000);
  });

  it('computes topics from params and data', () => {
    const { slice, write } = setup({
      fallbackMs: 10_000,
      topics: (_id, data) => (data?.running ? [RUN] : []),
    });
    renderHook(() => slice.useSync('t1'));
    expect(subscribedTopics()).toEqual([]);
    act(() => write('t1', { running: true }));
    expect(subscribedTopics()).toEqual([RUN]);
    expect(realtime.statusTopics).toEqual([RUN]);
  });

  it('revalidates on a notice', async () => {
    const { slice } = setup({ fallbackMs: 5000, topics: [GOALS] });
    const { result } = renderHook(() => slice.useSync('g1'));
    await realtime.handlers.at(-1)!.handler({ kind: 'resync' } as never);
    expect(result.current.revalidate).toHaveBeenCalledTimes(1);
  });

  it('stays idle without params or while disabled', () => {
    const { slice, useSync } = setup({ fallbackMs: 5000, topics: [GOALS] });
    renderHook(() => slice.useSync(null));
    expect(lastSchedule(useSync).refreshInterval).toBe(0);
    expect(subscribedTopics()).toEqual([]);

    renderHook(() => slice.useSync('g1', { enabled: false }));
    expect(subscribedTopics()).toEqual([]);
  });

  it('polls at the fallback until the realtime port is installed, then listens', () => {
    const port = {
      getStatus: () => 'live' as RealtimeStatus,
      subscribe: vi.fn(() => () => {}),
      subscribeStatus: () => () => {},
    };
    setReplicaLivePort(undefined);
    const { slice, useSync } = setup({ fallbackMs: 5000, topics: [GOALS] });
    renderHook(() => slice.useSync('g1'));
    expect(lastSchedule(useSync).refreshInterval).toBe(5000);

    act(() => setReplicaLivePort(port));
    expect(port.subscribe).toHaveBeenCalledWith(GOALS, expect.any(Function));
    expect(lastSchedule(useSync).refreshInterval).toBe(5 * 60_000);
    setReplicaLivePort(fakePort);
  });

  it('subscribes to the status once, not on every render', () => {
    const subscribeStatus = vi.spyOn(fakePort, 'subscribeStatus');
    const { slice } = setup({ fallbackMs: 5000, topics: [GOALS] });
    const { rerender } = renderHook(() => slice.useSync('g1'));
    rerender();
    rerender();
    expect(subscribeStatus).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes on unmount', () => {
    const { slice } = setup({ fallbackMs: 5000, topics: [GOALS] });
    const { unmount } = renderHook(() => slice.useSync('g1'));
    expect(subscribedTopics()).toEqual([GOALS]);
    unmount();
    expect(subscribedTopics()).toEqual([]);
  });

  it('keeps polling while hidden only when asked', () => {
    const { slice, useSync } = setup({ fallbackMs: 5000, pauseWhenHidden: false, topics: [GOALS] });
    renderHook(() => slice.useSync('g1'));
    expect(lastSchedule(useSync).refreshWhenHidden).toBe(true);
  });

  it('picks the fallback from the data when fallbackMs is a function', () => {
    const { slice, useSync, write } = setup({
      fallbackMs: (data) => (data ? 5000 : 60_000),
      topics: [GOALS],
    });
    const { rerender } = renderHook(() => slice.useSync('a'));
    expect(useSync.mock.calls.at(-1)?.[1]).toMatchObject({ refreshInterval: 60_000 });
    act(() => write('a', { running: true }));
    rerender();
    expect(useSync.mock.calls.at(-1)?.[1]).toMatchObject({ refreshInterval: 5000 });
  });

  it('neither polls nor listens for a caller that opts out with live: false', () => {
    const { slice, useSync } = setup({ fallbackMs: 3000, topics: [GOALS] });
    renderHook(() => slice.useSync('a', { live: false }));
    const options = useSync.mock.calls.at(-1)?.[1];
    expect(options).toMatchObject({ refreshInterval: 0 });
    expect(options).not.toHaveProperty('live');
    expect(useSync.mock.calls.at(-1)?.[0]).toBe('a');
    expect(subscribedTopics()).toEqual([]);
  });

  it('refuses a refreshInterval of its own on a live slice', () => {
    const { slice } = setup({ fallbackMs: 5000, topics: [GOALS] });
    expect(() => renderHook(() => slice.useSync('g1', { refreshInterval: 1000 }))).toThrow(/live/);
  });
});
