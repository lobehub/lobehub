import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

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
}

/**
 * What `live` needs from the realtime layer. `@/libs/realtime` installs it when it loads: this
 * module cannot import it, because the realtime layer reaches stores whose modules define
 * replicas while `@/libs/replica` is still evaluating. Until it is installed every live view
 * reads `off` and polls at its fallback, which is what a deployment without push does anyway.
 */
export interface ReplicaLivePort {
  getStatus: (topics: readonly RealtimeTopic[]) => RealtimeStatus;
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

const useLiveTopics = (
  key: string,
  topics: readonly RealtimeTopic[],
  handler: () => Promise<unknown>,
) => {
  const latest = useRef(handler);
  latest.current = handler;
  const topicsRef = useRef(topics);
  topicsRef.current = topics;

  useEffect(() => {
    if (!key || topicsRef.current.length === 0) return;
    ensurePort();
    const run = coalesceRefresh(() => latest.current());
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
  get: () => TStore;
  live: ReplicaLiveOptions<TParams, TData>;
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

/** Wrap a slice's `useSync` so it polls and listens as `live` declares. */
export const withLive = <TSlice extends SliceWithSync<TParams>, TStore, TParams, TData>(
  slice: TSlice,
  { get, live, resource, view, writes }: WithLiveContext<TStore, TParams, TData>,
): TSlice => {
  const baseUseSync = slice.useSync;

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
    const refreshInterval = idle
      ? 0
      : liveRefreshInterval(status, fallbackMs, live.liveMs ?? defaultLiveMs(topics));

    const sync = baseUseSync(params, {
      ...options,
      refreshInterval,
      ...(live.pauseWhenHidden === false && { refreshWhenHidden: true }),
    });
    useLiveTopics(listening, topics, () => sync.revalidate());
    return sync;
  };

  return { ...slice, useSync };
};
