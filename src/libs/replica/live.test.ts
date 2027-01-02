import { act, render, renderHook } from '@testing-library/react';
import { Activity, createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { RealtimeStatus, RealtimeTopic } from '@/libs/realtime/hub';

import type { ReplicaLiveOptions, ReplicaLivePort } from './live';

const realtime = {
  handlers: [] as Array<{ handler: (event: never) => unknown; topic: RealtimeTopic }>,
  noticedAt: undefined as number | undefined,
  status: 'off' as RealtimeStatus,
  statusListeners: new Set<() => void>(),
  statusTopics: [] as unknown[],
};

vi.mock('@/libs/realtime', () => ({}));

const { createLiveWrites, setReplicaLivePort, trackReadStarts, withLive } = await import('./live');
type LiveOptions = ReplicaLiveOptions<string, { running: boolean }>;

const fakePort: ReplicaLivePort = {
  getStatus: (topics) => {
    realtime.statusTopics = [...topics];
    return realtime.status;
  },
  noticedAt: () => realtime.noticedAt,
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

const setup = (
  live: LiveOptions,
  confirmedAt: (key: string) => number | undefined = () => {},
  readingSince: (key: string) => number | undefined = () => {},
) => {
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
      confirmedAt,
      get: () => state,
      readingSince,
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

/** Reads every render of `useSync` asked for, however many views it served. */
const readCount = (useSync: ReturnType<typeof setup>['useSync']) =>
  useSync.mock.results.reduce((sum, call) => sum + call.value.revalidate.mock.calls.length, 0);

/** Deliver one notice to every view listening, as the hub does, and let the refresh run. */
const notify = async () => {
  for (const { handler } of realtime.handlers) handler({ kind: 'user', topic: 'goals' } as never);
  await Promise.resolve();
};

describe('withLive', () => {
  beforeEach(() => {
    realtime.handlers = [];
    realtime.noticedAt = undefined;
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
    const { slice, useSync } = setup({ fallbackMs: 5000, topics: [GOALS] });
    renderHook(() => slice.useSync('g1'));
    await notify();
    expect(readCount(useSync)).toBe(1);
  });

  it('reads a key once when several views of it hear the same notice', async () => {
    const { slice, useSync } = setup({ fallbackMs: 5000, topics: [GOALS] });
    renderHook(() => slice.useSync('g1'));
    renderHook(() => slice.useSync('g1'));
    renderHook(() => slice.useSync('g2'));
    await notify();
    // One read for g1 (two views) and one for g2.
    expect(readCount(useSync)).toBe(2);
  });

  describe('mount after a notice', () => {
    const listening: LiveOptions = { fallbackMs: 0, topics: [GOALS] };

    it('reads when a notice landed after the copy was read, whatever the dedupe window', async () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 1000;
      const { slice, useSync } = setup(listening, () => Date.now() - 5000);
      renderHook(() => slice.useSync('g1'));
      await Promise.resolve();
      expect(readCount(useSync)).toBe(1);
    });

    it('reads once for views of one key that mount, or go live, together', async () => {
      realtime.noticedAt = Date.now() - 1000;
      const { slice, useSync } = setup(listening, () => Date.now() - 5000);
      renderHook(() => slice.useSync('g1'));
      renderHook(() => slice.useSync('g1'));
      // Going live resyncs: the views' mount checks and the resync notice are one read.
      act(() => setStatus('live'));
      await notify();
      expect(readCount(useSync)).toBe(1);
    });

    it('leaves the read to SWR without a notice since, without push, or with no copy yet', async () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 5000;
      const fresh = setup(listening, () => Date.now() - 1000);
      renderHook(() => fresh.slice.useSync('g1'));

      const never = setup(listening, () => undefined);
      renderHook(() => never.slice.useSync('g1'));

      realtime.status = 'off';
      realtime.noticedAt = undefined;
      const off = setup(listening, () => Date.now() - 5000);
      renderHook(() => off.slice.useSync('g1'));

      await Promise.resolve();
      expect(readCount(fresh.useSync)).toBe(0);
      expect(readCount(never.useSync)).toBe(0);
      expect(readCount(off.useSync)).toBe(0);
    });

    it('does not read again while a read that started after the notice is in flight', async () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 1000;
      const { slice, useSync } = setup(
        listening,
        () => Date.now() - 5000,
        () => Date.now() - 500,
      );
      renderHook(() => slice.useSync('g1'));
      await Promise.resolve();
      expect(readCount(useSync)).toBe(0);
    });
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

  describe('trustOnMount', () => {
    const trusted: LiveOptions = { fallbackMs: 0, topics: [GOALS], trustOnMount: true };
    const mount = (live: LiveOptions, readAt: number | undefined) => {
      const { slice, useSync } = setup(live, () => readAt);
      renderHook(() => slice.useSync('g1'));
      return lastSchedule(useSync).revalidateIfStale;
    };

    it('keeps the copy on mount when it was read after the last notice', () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 10_000;
      expect(mount(trusted, Date.now() - 5000)).toBe(false);
    });

    it('reads again when a notice or resync landed after the read', () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 1000;
      expect(mount(trusted, Date.now() - 5000)).toBeUndefined();
    });

    it('reads again once the copy is older than the safety net', () => {
      realtime.status = 'live';
      realtime.noticedAt = 0;
      expect(mount(trusted, Date.now() - 5 * 60_000 - 1)).toBeUndefined();
    });

    it('reads again when the copy was never confirmed in this session', () => {
      realtime.status = 'live';
      realtime.noticedAt = 0;
      expect(mount(trusted, undefined)).toBeUndefined();
    });

    it('reads when a vouched render commits after a notice landed, as a route shown again does', async () => {
      realtime.status = 'live';
      realtime.noticedAt = Date.now() - 10_000;
      const { slice, useSync } = setup(trusted, () => Date.now() - 5000);
      const Probe = () => {
        slice.useSync('g1');
        return null;
      };
      // Rendered while hidden: that render vouches, but React commits it only once shown.
      const probe = createElement(Probe);
      const view = render(createElement(Activity, { children: probe, mode: 'hidden' }));
      expect(lastSchedule(useSync).revalidateIfStale).toBe(false);

      realtime.noticedAt = Date.now();
      const renders = useSync.mock.calls.length;
      view.rerender(createElement(Activity, { children: probe, mode: 'visible' }));

      // React shows the hidden render as it is: SWR keeps the copy, so the slice must read.
      expect(useSync.mock.calls.length).toBe(renders);
      await Promise.resolve();
      expect(readCount(useSync)).toBe(1);
    });

    it('reads again while push is not live, or when the slice does not opt in', () => {
      realtime.noticedAt = 0;
      realtime.status = 'connecting';
      expect(mount(trusted, Date.now())).toBeUndefined();
      realtime.status = 'live';
      expect(mount({ ...trusted, trustOnMount: false }, Date.now())).toBeUndefined();
    });
  });

  describe('trackReadStarts', () => {
    it('dates a read by its start, so a notice during the read is not covered by it', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(100);
      const read = Promise.withResolvers<string>();
      const tracked = trackReadStarts(
        () => read.promise,
        (id: string) => id,
      );
      const pending = tracked.fetcher('a');
      now.mockReturnValue(200);
      read.resolve('data');
      await expect(pending).resolves.toBe('data');
      expect(tracked.startedAt('a')).toBe(100);
      now.mockRestore();
    });

    it('reports the start of a read in flight until it settles', async () => {
      const now = vi.spyOn(Date, 'now').mockReturnValue(100);
      const read = Promise.withResolvers<string>();
      const tracked = trackReadStarts(
        () => read.promise,
        (id: string) => id,
      );
      const pending = tracked.fetcher('a');
      expect(tracked.readingSince('a')).toBe(100);
      read.resolve('data');
      await pending;
      expect(tracked.readingSince('a')).toBeUndefined();
      now.mockRestore();
    });

    it('keeps the latest start when reads overlap', async () => {
      const now = vi.spyOn(Date, 'now');
      const reads = [Promise.withResolvers<string>(), Promise.withResolvers<string>()];
      let call = 0;
      const tracked = trackReadStarts(
        () => reads[call++].promise,
        (id: string) => id,
      );
      now.mockReturnValue(100);
      const first = tracked.fetcher('a');
      now.mockReturnValue(150);
      const second = tracked.fetcher('a');
      reads[1].resolve('new');
      await second;
      reads[0].resolve('old');
      await first;
      expect(tracked.startedAt('a')).toBe(150);
      now.mockRestore();
    });

    it('records nothing for a failed read or a later page', async () => {
      const tracked = trackReadStarts(
        async (id: string, cursor?: unknown) => {
          if (id === 'bad') throw new Error('down');
          return cursor;
        },
        (id: string) => id,
      );
      await expect(tracked.fetcher('bad')).rejects.toThrow('down');
      await expect(tracked.fetcher('a', 2)).resolves.toBe(2);
      expect(tracked.startedAt('bad')).toBeUndefined();
      expect(tracked.startedAt('a')).toBeUndefined();
    });
  });

  it('refuses a refreshInterval of its own on a live slice', () => {
    const { slice } = setup({ fallbackMs: 5000, topics: [GOALS] });
    expect(() => renderHook(() => slice.useSync('g1', { refreshInterval: 1000 }))).toThrow(/live/);
  });
});
