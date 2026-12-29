import { useDebounce } from 'ahooks';
import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { useSingleton } from '@/hooks/useSingleton';
import { useClientDataSWR } from '@/libs/swr';
import { lambdaClient } from '@/libs/trpc/client';

import type { TopicPreviewTarget } from '../types';

export const TOPIC_PREVIEW_LIMIT = 15;
export const TOPIC_PREVIEW_CACHE_LIMIT = 50;
export const TOPIC_PREVIEW_PRELOAD_INITIAL_COUNT = 6;
export const TOPIC_PREVIEW_PRELOAD_NEIGHBOR_RADIUS = 2;
export const TOPIC_PREVIEW_PRELOAD_CONCURRENCY = 2;
export const TOPIC_PREVIEW_PRELOAD_DELAY_MS = 100;
const TOPIC_PREVIEW_DEBOUNCE_MS = 80;

export type TopicPreviewPayload = Awaited<
  ReturnType<typeof lambdaClient.topic.getTopicPreview.query>
>;

export interface TopicPreviewQueryParams {
  aroundMessageId?: string;
  highlightQuery?: string;
  topicId: string;
}

export interface TopicPreviewCacheEntry {
  data: TopicPreviewPayload;
  key: string;
}

export interface TopicPreviewView {
  data: TopicPreviewPayload | undefined;
  error: unknown;
  isLoading: boolean;
  status: 'error' | 'idle' | 'loading' | 'ready';
}

export const buildTopicPreviewKey = (
  target: Pick<TopicPreviewTarget, 'aroundMessageId' | 'highlightQuery' | 'topicId'> | undefined,
): string | null => {
  if (!target?.topicId) return null;
  const trimmedQuery = target.aroundMessageId
    ? target.highlightQuery?.trim().slice(0, 200) || null
    : null;
  return JSON.stringify([target.topicId, target.aroundMessageId ?? null, trimmedQuery]);
};

const parseTopicPreviewKey = (key: string): TopicPreviewQueryParams => {
  const [topicId, aroundMessageId, highlightQuery] = JSON.parse(key) as [
    string,
    string | null,
    string | null,
  ];
  return {
    aroundMessageId: aroundMessageId ?? undefined,
    highlightQuery: highlightQuery ?? undefined,
    topicId,
  };
};

/**
 * Picks which result previews to warm in the background: immediate neighbors
 * around the active row first (forward biased), then the remaining top fold.
 */
export const selectPreviewPreloadTargets = (
  orderedTargets: readonly TopicPreviewTarget[],
  activeTarget: TopicPreviewTarget | undefined,
): TopicPreviewTarget[] => {
  const activeKey = buildTopicPreviewKey(activeTarget);
  const seen = new Set<string>(activeKey ? [activeKey] : []);
  const selected: TopicPreviewTarget[] = [];

  const pushIfNew = (candidate: TopicPreviewTarget | undefined) => {
    const key = buildTopicPreviewKey(candidate);
    if (!key || seen.has(key) || !candidate) return;
    seen.add(key);
    selected.push(candidate);
  };

  const activeIndex = activeKey
    ? orderedTargets.findIndex((item) => buildTopicPreviewKey(item) === activeKey)
    : -1;

  if (activeIndex >= 0) {
    for (let offset = 1; offset <= TOPIC_PREVIEW_PRELOAD_NEIGHBOR_RADIUS; offset += 1) {
      pushIfNew(orderedTargets[activeIndex + offset]);
    }
    for (let offset = 1; offset <= TOPIC_PREVIEW_PRELOAD_NEIGHBOR_RADIUS; offset += 1) {
      pushIfNew(orderedTargets[activeIndex - offset]);
    }
  }

  for (
    let i = 0;
    i < Math.min(orderedTargets.length, TOPIC_PREVIEW_PRELOAD_INITIAL_COUNT);
    i += 1
  ) {
    pushIfNew(orderedTargets[i]);
  }

  return selected;
};

/**
 * Per-palette preview store coordinating LRU caching, in-flight request
 * deduplication, and bounded background preloading so hovering hits feels instant.
 */
export const createTopicPreviewStore = (
  fetcher: (params: TopicPreviewQueryParams) => Promise<TopicPreviewPayload>,
) => {
  const cache = new Map<string, TopicPreviewPayload>();
  const inFlight = new Map<string, Promise<TopicPreviewPayload>>();
  const listeners = new Set<(key: string) => void>();

  const setCached = (key: string, payload: TopicPreviewPayload) => {
    cache.delete(key);
    cache.set(key, payload);
    if (cache.size > TOPIC_PREVIEW_CACHE_LIMIT) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
  };

  const notify = (key: string) => {
    for (const listener of listeners) listener(key);
  };

  const get = (key: string): TopicPreviewCacheEntry | undefined => {
    if (!cache.has(key)) return undefined;
    return { data: cache.get(key)!, key };
  };

  const fetch = (
    key: string,
    params: TopicPreviewQueryParams,
    options?: { force?: boolean },
  ): Promise<TopicPreviewPayload> => {
    const force = options?.force ?? false;
    if (!force && cache.has(key)) {
      return Promise.resolve(cache.get(key)!);
    }
    if (!force && inFlight.has(key)) {
      return inFlight.get(key)!;
    }

    const promise = fetcher(params)
      .then((payload) => {
        setCached(key, payload);
        notify(key);
        return payload;
      })
      .finally(() => {
        if (inFlight.get(key) === promise) {
          inFlight.delete(key);
        }
      });

    inFlight.set(key, promise);
    return promise;
  };

  interface PreloadTask {
    concurrency: number;
    key: string;
    params: TopicPreviewQueryParams;
    resolve: () => void;
    signal?: AbortSignal;
  }

  let activePreloads = 0;
  const preloadQueue: PreloadTask[] = [];

  const drainPreloadQueue = () => {
    let i = 0;
    while (i < preloadQueue.length) {
      const task = preloadQueue[i];
      if (!task || task.signal?.aborted || cache.has(task.key) || inFlight.has(task.key)) {
        preloadQueue.splice(i, 1);
        task?.resolve();
        continue;
      }
      if (activePreloads >= task.concurrency) {
        i += 1;
        continue;
      }
      preloadQueue.splice(i, 1);
      activePreloads += 1;
      void fetch(task.key, task.params)
        .catch(() => {
          // Background preloading must not surface transient errors or poison cache.
        })
        .finally(() => {
          activePreloads -= 1;
          task.resolve();
          drainPreloadQueue();
        });
    }
  };

  const preload = async (
    targets: readonly TopicPreviewTarget[],
    options?: { concurrency?: number; signal?: AbortSignal },
  ): Promise<void> => {
    const signal = options?.signal;
    if (signal?.aborted) return;

    const concurrency = Math.max(1, options?.concurrency ?? TOPIC_PREVIEW_PRELOAD_CONCURRENCY);
    const seen = new Set<string>();
    const pending: Promise<void>[] = [];

    for (const target of targets) {
      const key = buildTopicPreviewKey(target);
      if (!key || seen.has(key) || cache.has(key) || inFlight.has(key)) continue;
      seen.add(key);
      pending.push(
        new Promise<void>((resolve) => {
          preloadQueue.push({
            concurrency,
            key,
            params: parseTopicPreviewKey(key),
            resolve,
            signal,
          });
        }),
      );
    }
    if (pending.length === 0) return;

    const onAbort = () => drainPreloadQueue();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      drainPreloadQueue();
      await Promise.all(pending);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  };

  const subscribe = (listener: (key: string) => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  return {
    cache,
    fetch,
    get,
    inFlight,
    preload,
    subscribe,
  };
};

/**
 * Resolves the cache entry for the currently selected preview target.
 * Live SWR data for the active debounced key always wins; when switching to
 * a topic already fetched or preloaded in this palette session, return it
 * immediately so the pane never flashes a skeleton during the 80ms debounce window.
 */
export const resolveTopicPreviewCache = ({
  cachedPayload,
  debouncedKey,
  immediateKey,
  sessionCache,
  swrData,
}: {
  cachedPayload?: TopicPreviewPayload;
  debouncedKey: string | null;
  immediateKey: string | null;
  sessionCache?: ReadonlyMap<string, TopicPreviewPayload>;
  swrData?: TopicPreviewCacheEntry;
}): TopicPreviewCacheEntry | undefined => {
  if (!immediateKey) return undefined;
  if (immediateKey === debouncedKey && swrData?.key === immediateKey) {
    return swrData;
  }
  const fallback = cachedPayload !== undefined ? cachedPayload : sessionCache?.get(immediateKey);
  if (fallback !== undefined) {
    return { data: fallback, key: immediateKey };
  }
  return undefined;
};

/**
 * Selects what the preview pane shows for `requestKey`. Never displays a
 * previous topic's messages as the answer to a newly hovered or failed topic.
 */
export const selectTopicPreviewView = ({
  cache,
  error,
  requestKey,
}: {
  cache?: TopicPreviewCacheEntry;
  error?: unknown;
  requestKey: string | null;
}): TopicPreviewView => {
  if (!requestKey) {
    return { data: undefined, error: undefined, isLoading: false, status: 'idle' };
  }

  if (cache?.key === requestKey) {
    return { data: cache.data, error: undefined, isLoading: false, status: 'ready' };
  }

  if (error) {
    return { data: undefined, error, isLoading: false, status: 'error' };
  }

  return { data: undefined, error: undefined, isLoading: true, status: 'loading' };
};

export const retryTopicPreview = async ({
  debouncedKey,
  mutate,
  parsed,
  store,
}: {
  debouncedKey: string | null;
  mutate: (
    data?: () => Promise<TopicPreviewCacheEntry>,
    opts?: { revalidate?: boolean; throwOnError?: boolean },
  ) => Promise<TopicPreviewCacheEntry | undefined>;
  parsed: TopicPreviewQueryParams | undefined;
  store: Pick<ReturnType<typeof createTopicPreviewStore>, 'fetch'>;
}): Promise<TopicPreviewCacheEntry | undefined> => {
  try {
    if (!debouncedKey || !parsed) {
      return await mutate();
    }
    return await mutate(
      async () => ({
        data: await store.fetch(debouncedKey, parsed, { force: true }),
        key: debouncedKey,
      }),
      { revalidate: false, throwOnError: false },
    );
  } catch {
    return undefined;
  }
};

export interface UseTopicPreviewOptions {
  preloadEnabled?: boolean;
  preloadTargets?: readonly TopicPreviewTarget[];
}

export const useTopicPreview = (
  target: TopicPreviewTarget | undefined,
  options?: UseTopicPreviewOptions,
) => {
  const preloadEnabled = options?.preloadEnabled ?? false;
  const preloadTargets = options?.preloadTargets;
  const immediateKey = buildTopicPreviewKey(target);
  const debouncedKey = useDebounce(immediateKey, { wait: TOPIC_PREVIEW_DEBOUNCE_MS });

  const store = useSingleton(() =>
    createTopicPreviewStore((params) =>
      lambdaClient.topic.getTopicPreview.query({
        aroundMessageId: params.aroundMessageId,
        highlightQuery: params.highlightQuery,
        limit: TOPIC_PREVIEW_LIMIT,
        topicId: params.topicId,
      }),
    ),
  );

  const cachedPayload = useSyncExternalStore(
    store.subscribe,
    () => (immediateKey ? store.cache.get(immediateKey) : undefined),
    () => undefined,
  );

  const parsed = useMemo(
    () => (debouncedKey ? parseTopicPreviewKey(debouncedKey) : undefined),
    [debouncedKey],
  );

  const { data, error, mutate } = useClientDataSWR<TopicPreviewCacheEntry>(
    parsed && debouncedKey ? ['cmdkTopicPreview', debouncedKey] : null,
    async () => ({
      data: await store.fetch(debouncedKey!, parsed!),
      key: debouncedKey!,
    }),
    {
      keepPreviousData: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  useEffect(() => {
    if (!preloadEnabled || !preloadTargets || preloadTargets.length === 0) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const candidates = selectPreviewPreloadTargets(preloadTargets, target);
      void store.preload(candidates, { signal: controller.signal });
    }, TOPIC_PREVIEW_PRELOAD_DELAY_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [immediateKey, preloadEnabled, preloadTargets, store]);

  // Serve cached or preloaded previews immediately during debounce while still
  // keeping uncached targets on the loading state so the prior topic never flashes.
  const view = useMemo(
    () =>
      selectTopicPreviewView({
        cache: resolveTopicPreviewCache({
          cachedPayload,
          debouncedKey,
          immediateKey,
          swrData: data,
        }),
        error: immediateKey === debouncedKey ? error : undefined,
        requestKey: immediateKey,
      }),
    [cachedPayload, data, debouncedKey, error, immediateKey],
  );

  const retry = () => retryTopicPreview({ debouncedKey, mutate, parsed, store });

  return { ...view, retry };
};
