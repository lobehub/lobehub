import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { coalesceRefresh } from '@/libs/realtime/coalesce';
import type { RealtimeEvent, RealtimeStatus, RealtimeTopic } from '@/libs/realtime/hub';
import {
  liveRefreshInterval,
  REALTIME_SAFETY_REFRESH_MS,
  RUN_LIVE_REFRESH_MS,
} from '@/libs/realtime/policy';

/**
 * How a replica keeps itself current from server push, with polling as the fallback. Declared on
 * the slice, next to its fetcher, so a view only calls `useSync(params)`.
 */
export interface ReplicaLiveOptions<TParams, TData> {
  /**
   * Polling gate: while it returns false the view stops its fallback poll (or drops to
   * `idleFallbackMs`) but keeps listening, so a notice still wakes it. Default: always active.
   */
  activeWhile?: (data: TData | undefined, params: TParams) => boolean;
  /**
   * Poll interval while push is not live (ms); `0` relies on notices, focus and reconnect only.
   * A function picks it from the current data (a list polled slower while it holds nothing).
   */
  fallbackMs: number | ((data: TData | undefined, params: TParams) => number);
  /** Poll interval while inactive and push is not live (ms). Default `0`. */
  idleFallbackMs?: number;
  /**
   * Safety-net poll while push is live (ms). Default: `RUN_LIVE_REFRESH_MS` when a run topic is
   * listed, else `REALTIME_SAFETY_REFRESH_MS`. Never polls faster than `fallbackMs`.
   */
  liveMs?: number;
  /** Pause the poll while the page is hidden; notices still apply. Default `true`. */
  pauseWhenHidden?: boolean;
  /** What to listen to: a fixed list, or computed from the params and the current data. */
  topics:
    readonly RealtimeTopic[] | ((params: TParams, data: TData | undefined) => RealtimeTopic[]);
  /**
   * Skip the re-read when a view mounts again while push vouches for the copy in memory (read
   * after the last notice or resync, within `liveMs`). Only for a resource whose every server
   * write sends a notice of its topics: a write without one stays unseen for up to `liveMs`.
   * Default `false`: every mount re-reads.
   */
  trustOnMount?: boolean;
}

/**
 * What `live` needs from the realtime layer. `@/libs/realtime` installs it when it loads: this
 * module cannot import it, because the realtime layer reaches stores whose modules define
 * replicas while `@/libs/replica` is still evaluating. Until it is installed every live view
 * reads `off` and polls at its fallback, which is what a deployment without push does anyway.
 */
export interface ReplicaLivePort {
  getStatus: (topics: readonly RealtimeTopic[]) => RealtimeStatus;
  /**
   * When something of `topics` last may have changed, or `undefined` when push cannot vouch for
   * a copy read before. Absent: never vouches, so every mount re-reads.
   */
  noticedAt?: (topics: readonly RealtimeTopic[]) => number | undefined;
  subscribe: (topic: RealtimeTopic, handler: (event: RealtimeEvent) => void) => () => void;
  subscribeStatus: (topics: readonly RealtimeTopic[], listener: () => void) => () => void;
}

let port: ReplicaLivePort | undefined;
let loading = false;
const portListeners = new Set<() => void>();

/** Install the realtime port; live views re-read their status and resubscribe. */
export const setReplicaLivePort = (next: ReplicaLivePort | undefined): void => {
  port = next;
  for (const listener of portListeners) listener();
};

/** Load the realtime layer the first time a live view needs it (it installs the port). */
const ensurePort = () => {
  if (port || loading) return;
  loading = true;
  import('@/libs/realtime').catch((error) => {
    loading = false;
    console.error('[replica] could not load the realtime layer; live views keep polling', error);
  });
};

const onPortChange = (listener: () => void) => {
  portListeners.add(listener);
  return () => {
    portListeners.delete(listener);
  };
};

const useLiveStatus = (key: string, topics: readonly RealtimeTopic[]): RealtimeStatus => {
  const topicsRef = useRef(topics);
  topicsRef.current = topics;
  // Stable per key: a new subscribe each render would make React re-subscribe every time.
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!key) return () => {};
      ensurePort();
      const offPort = onPortChange(listener);
      let offStatus = port?.subscribeStatus(topicsRef.current, listener);
      const offResubscribe = onPortChange(() => {
        offStatus?.();
        offStatus = port?.subscribeStatus(topicsRef.current, listener);
      });
      return () => {
        offPort();
        offResubscribe();
        offStatus?.();
      };
    },
    [key],
  );
  return useSyncExternalStore(
    subscribe,
    () => (key && port ? port.getStatus(topicsRef.current) : 'off'),
    () => 'off',
  );
};

const useLiveTopics = (key: string, topics: readonly RealtimeTopic[], handler: () => void) => {
  const latest = useRef(handler);
  latest.current = handler;
  const topicsRef = useRef(topics);
  topicsRef.current = topics;

  useEffect(() => {
    if (!key || topicsRef.current.length === 0) return;
    ensurePort();
    const run = () => latest.current();
    let offTopics: Array<() => void> = [];
    const subscribe = () => {
      offTopics.forEach((off) => off());
      offTopics = port ? topicsRef.current.map((topic) => port!.subscribe(topic, run)) : [];
    };
    subscribe();
    const offPort = onPortChange(subscribe);
    return () => {
      offPort();
      offTopics.forEach((off) => off());
    };
  }, [key]);
};

type Revalidate = { current: () => Promise<unknown> };

const noop = () => {};

interface ViewRefresh {
  leave: () => void;
  refresh: () => void;
}

/**
 * One refresh at a time per query, however many views of it are mounted: the hub hands a notice
 * to every view, and each would otherwise read the same thing again. The first call of a turn
 * reads at once and the rest of that turn joins it; a notice in a later turn, during the read,
 * runs one more after it.
 */
const createViewRefreshes = () => {
  const queries = new Map<string, { joining: boolean; run: () => void; views: Set<Revalidate> }>();
  return (query: string, view: Revalidate): ViewRefresh => {
    let entry = queries.get(query);
    if (!entry) {
      const views = new Set<Revalidate>();
      let last: Revalidate | undefined;
      entry = {
        joining: false,
        // Any view of the query revalidates it for all of them; the latest one is still mounted.
        run: coalesceRefresh(() => {
          for (const each of views) last = each;
          return last?.current();
        }),
        views,
      };
      queries.set(query, entry);
    }
    const joined = entry;
    joined.views.add(view);
    return {
      leave: () => {
        joined.views.delete(view);
        if (joined.views.size === 0 && queries.get(query) === joined) queries.delete(query);
      },
      refresh: () => {
        if (joined.joining) return;
        joined.joining = true;
        queueMicrotask(() => {
          joined.joining = false;
        });
        joined.run();
      },
    };
  };
};

/**
 * Remembers when each successful head read of a live slice started, per slot (scope + key): a
 * notice that lands while a read is in flight must not count as covered by that read. The slot
 * is taken when the read starts, so a read that outlives a scope switch stays with its scope.
 * `readingSince` tells a view mounting meanwhile that a read is already on its way.
 */
export const trackReadStarts = <TParams, TFetched>(
  fetcher: (params: TParams, cursor?: unknown) => Promise<TFetched>,
  slotOf: (params: TParams) => string,
) => {
  const starts = new Map<string, number>();
  const pending = new Map<string, number>();
  return {
    fetcher: async (params: TParams, cursor?: unknown): Promise<TFetched> => {
      // A later page confirms only its own rows, not the entry a mount would re-read.
      if (cursor !== undefined) return fetcher(params, cursor);
      const startedAt = Date.now();
      const slot = slotOf(params);
      pending.set(slot, Math.max(pending.get(slot) ?? 0, startedAt));
      try {
        const data = await fetcher(params);
        // Concurrent reads: the replica keeps the newest, so the latest start wins.
        starts.set(slot, Math.max(starts.get(slot) ?? 0, startedAt));
        return data;
      } finally {
        if (pending.get(slot) === startedAt) pending.delete(slot);
      }
    },
    readingSince: (slot: string): number | undefined => pending.get(slot),
    startedAt: (slot: string): number | undefined => starts.get(slot),
  };
};

/** Notifies live views whenever their slice writes its view, so `activeWhile` re-reads it. */
export const createLiveWrites = () => {
  const listeners = new Set<() => void>();
  return {
    notify: () => {
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

type LiveWrites = ReturnType<typeof createLiveWrites>;

interface SyncResult {
  revalidate: () => Promise<unknown>;
}

interface SliceWithSync<TParams> {
  useSync: (params: TParams | null | undefined, options?: any) => SyncResult;
}

interface WithLiveContext<TStore, TParams, TData> {
  /**
   * When the read that put the server's value of `key` in memory started; `undefined` when the
   * entry in memory is not one the server confirmed in this scope (absent, or from storage).
   */
  confirmedAt: (key: string) => number | undefined;
  get: () => TStore;
  live: ReplicaLiveOptions<TParams, TData>;
  /** When the latest server read of `key` still in flight started; `undefined` when none is. */
  readingSince: (key: string) => number | undefined;
  resource: { key: (params: TParams) => string; name?: string };
  view: { get: (state: TStore, key: string) => TData | undefined };
  writes: LiveWrites;
}

const NO_TOPICS: RealtimeTopic[] = [];
const isDev = process.env.NODE_ENV !== 'production';

const defaultLiveMs = (topics: readonly RealtimeTopic[]) =>
  topics.some((topic) => topic.kind === 'operation')
    ? RUN_LIVE_REFRESH_MS
    : REALTIME_SAFETY_REFRESH_MS;

/**
 * Whether a notice or resync of `topics` landed after the read that started at `readAt`: the
 * copy may be stale. `false` while push is not live or nothing was read.
 */
const noticedSince = (readAt: number | undefined, topics: readonly RealtimeTopic[]) => {
  if (readAt === undefined || topics.length === 0) return false;
  const noticedAt = port?.noticedAt?.(topics);
  return noticedAt !== undefined && noticedAt >= readAt;
};

/**
 * Whether push vouches for the copy in memory: the server's read of it started after the last
 * notice or resync of its topics, and within the safety window, so a missed notice still costs
 * at most `maxAgeMs`.
 */
const isVouched = (
  readAt: number | undefined,
  topics: readonly RealtimeTopic[],
  maxAgeMs: number,
): boolean => {
  if (readAt === undefined || topics.length === 0) return false;
  const noticedAt = port?.noticedAt?.(topics);
  return noticedAt !== undefined && readAt > noticedAt && Date.now() - readAt < maxAgeMs;
};

/** Wrap a slice's `useSync` so it polls and listens as `live` declares. */
export const withLive = <TSlice extends SliceWithSync<TParams>, TStore, TParams, TData>(
  slice: TSlice,
  {
    confirmedAt,
    get,
    live,
    readingSince,
    resource,
    view,
    writes,
  }: WithLiveContext<TStore, TParams, TData>,
): TSlice => {
  const baseUseSync = slice.useSync;
  const joinRefresh = createViewRefreshes();

  const useSync: TSlice['useSync'] = (params, callOptions) => {
    // `live: false` is a caller that only shows the value (a detail row among many): it reads
    // and revalidates on focus, but neither polls nor holds a stream open.
    const { live: callLive, ...options } = callOptions ?? {};
    const passive = callLive === false;
    if (isDev && options.refreshInterval !== undefined)
      throw new Error(
        `[replica] "${resource.name ?? 'resource'}" is live: declare its polling in \`live\`, not in useSync's refreshInterval`,
      );

    const idle = passive || params === null || params === undefined || options.enabled === false;
    // A string keeps the snapshot stable for useSyncExternalStore: "<fallback ms>|<topics json>".
    const snapshot = useSyncExternalStore(
      writes.subscribe,
      () => {
        if (idle) return '';
        const data = view.get(get(), resource.key(params as TParams));
        const active = live.activeWhile?.(data, params as TParams) ?? true;
        const fallbackMs = active
          ? typeof live.fallbackMs === 'function'
            ? live.fallbackMs(data, params as TParams)
            : live.fallbackMs
          : (live.idleFallbackMs ?? 0);
        const topics =
          typeof live.topics === 'function' ? live.topics(params as TParams, data) : live.topics;
        return `${fallbackMs}|${JSON.stringify(topics)}`;
      },
      () => '',
    );
    const separator = snapshot.indexOf('|');
    const fallbackMs = separator > 0 ? Number(snapshot.slice(0, separator)) : 0;
    const topicsKey = separator > 0 ? snapshot.slice(separator + 1) : '';
    const topics: readonly RealtimeTopic[] = topicsKey ? JSON.parse(topicsKey) : NO_TOPICS;
    const listening = topics.length > 0 ? topicsKey : '';

    const status = useLiveStatus(listening, topics);
    const liveMs = live.liveMs ?? defaultLiveMs(topics);
    const refreshInterval = idle ? 0 : liveRefreshInterval(status, fallbackMs, liveMs);
    // A view that mounts again (a route the user returns to) skips the re-read while push
    // vouches for the copy; any notice since then re-reads as before.
    const vouched =
      live.trustOnMount === true &&
      !idle &&
      status === 'live' &&
      isVouched(confirmedAt(resource.key(params as TParams)), topics, liveMs);

    const sync = baseUseSync(params, {
      ...options,
      refreshInterval,
      ...(vouched && { revalidateIfStale: false }),
      ...(live.pauseWhenHidden === false && { refreshWhenHidden: true }),
    });
    const revalidate = useRef(sync.revalidate);
    revalidate.current = sync.revalidate;
    const refresh = useRef<ViewRefresh['refresh']>(noop);
    // Views of one query share a refresh; params tell apart queries that share an entry. Joined
    // in a layout effect, so the mount check below already reads through it.
    const query = listening
      ? `${resource.key(params as TParams)}\u0000${JSON.stringify(params)}`
      : '';
    useLayoutEffect(() => {
      if (!query) return;
      const joined = joinRefresh(query, revalidate);
      refresh.current = joined.refresh;
      return () => {
        refresh.current = noop;
        joined.leave();
      };
    }, [query]);
    useLiveTopics(listening, topics, () => refresh.current());

    // On mount, a notice since the copy was read means it may be stale: read it, whatever the
    // dedupe window or what the render decided. React may commit a render well after it ran (a
    // route rendered while hidden, then shown), so a copy that render vouched for is checked again
    // too. A read that started after the notice is already on its way. The shared refresh merges
    // the views mounting (or going live) together; it runs before SWR's own mount read, which then
    // joins it.
    const mountedKey = idle || status !== 'live' ? undefined : resource.key(params as TParams);
    useLayoutEffect(() => {
      if (mountedKey === undefined) return;
      const readAt = confirmedAt(mountedKey);
      const stale = vouched ? !isVouched(readAt, topics, liveMs) : noticedSince(readAt, topics);
      const inFlight = readingSince(mountedKey);
      const onItsWay = inFlight !== undefined && !noticedSince(inFlight, topics);
      if (stale && !onItsWay) refresh.current();
    }, [mountedKey]);
    return sync;
  };

  return { ...slice, useSync };
};
