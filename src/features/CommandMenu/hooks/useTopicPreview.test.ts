import { describe, expect, it, vi } from 'vitest';

import type { TopicPreviewTarget } from '../types';
import {
  buildTopicPreviewKey,
  createTopicPreviewStore,
  resolveTopicPreviewCache,
  retryTopicPreview,
  selectPreviewPreloadTargets,
  selectTopicPreviewView,
  TOPIC_PREVIEW_CACHE_LIMIT,
  type TopicPreviewCacheEntry,
  type TopicPreviewPayload,
} from './useTopicPreview';

const samplePayload: TopicPreviewPayload = {
  hasEarlier: false,
  hasLater: false,
  items: [
    {
      agentId: 'agt_1',
      content: 'hello',
      createdAt: new Date('2026-12-20T00:00:00.000Z'),
      id: 'msg_1',
      role: 'user',
    },
  ],
  matchedMessageId: null,
  topic: {
    agentId: 'agt_1',
    groupId: null,
    id: 'tpc_1',
    title: 'Topic 1',
    updatedAt: new Date('2026-12-20T00:00:00.000Z'),
  },
  total: 1,
};

describe('buildTopicPreviewKey', () => {
  it('returns null when topicId is missing', () => {
    expect(buildTopicPreviewKey(undefined)).toBeNull();
    expect(buildTopicPreviewKey({ topicId: '' })).toBeNull();
  });

  it('includes topicId, aroundMessageId, and highlightQuery only when matched', () => {
    expect(buildTopicPreviewKey({ highlightQuery: 'ignored', topicId: 'tpc_1' })).toBe(
      JSON.stringify(['tpc_1', null, null]),
    );
    expect(
      buildTopicPreviewKey({
        aroundMessageId: 'msg_9',
        highlightQuery: '  needle  ',
        topicId: 'tpc_1',
      }),
    ).toBe(JSON.stringify(['tpc_1', 'msg_9', 'needle']));
    expect(buildTopicPreviewKey({ aroundMessageId: 'msg_9', topicId: 'tpc_1' })).toBe(
      JSON.stringify(['tpc_1', 'msg_9', null]),
    );
  });
});

describe('resolveTopicPreviewCache', () => {
  const keyA = JSON.stringify(['tpc_1', null, null]);
  const keyB = JSON.stringify(['tpc_2', null, null]);
  const keyNull = JSON.stringify(['tpc_missing', null, null]);
  const swrA: TopicPreviewCacheEntry = { data: samplePayload, key: keyA };

  it('returns session-cached data immediately while debounce lags on a revisited topic', () => {
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyA, samplePayload]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyB,
        immediateKey: keyA,
        sessionCache,
        swrData: undefined,
      }),
    ).toEqual(swrA);
  });

  it('preserves cached null payloads for deleted/unavailable topics', () => {
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyNull, null]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyB,
        immediateKey: keyNull,
        sessionCache,
        swrData: undefined,
      }),
    ).toEqual({ data: null, key: keyNull });
  });

  it('prefers live SWR data once debounce catches up', () => {
    const stalePayload: TopicPreviewPayload = { ...samplePayload!, total: 0 };
    const sessionCache = new Map<string, TopicPreviewPayload>([[keyA, stalePayload]]);
    expect(
      resolveTopicPreviewCache({
        debouncedKey: keyA,
        immediateKey: keyA,
        sessionCache,
        swrData: swrA,
      }),
    ).toBe(swrA);
  });

  it('prefers live SWR data over cachedPayload when caught up and falls back during debounce', () => {
    const preloadedPayload: TopicPreviewPayload = { ...samplePayload!, total: 2 };
    expect(
      resolveTopicPreviewCache({
        cachedPayload: preloadedPayload,
        debouncedKey: keyA,
        immediateKey: keyA,
        swrData: swrA,
      }),
    ).toBe(swrA);
    expect(
      resolveTopicPreviewCache({
        cachedPayload: preloadedPayload,
        debouncedKey: keyB,
        immediateKey: keyA,
        swrData: undefined,
      }),
    ).toEqual({ data: preloadedPayload, key: keyA });
  });
});

describe('selectTopicPreviewView', () => {
  const cached: TopicPreviewCacheEntry = {
    data: samplePayload,
    key: JSON.stringify(['tpc_1', null, null]),
  };

  it('returns idle when requestKey is null', () => {
    expect(selectTopicPreviewView({ cache: cached, requestKey: null })).toEqual({
      data: undefined,
      error: undefined,
      isLoading: false,
      status: 'idle',
    });
  });

  it('returns ready when cache key matches requestKey', () => {
    expect(selectTopicPreviewView({ cache: cached, requestKey: cached.key })).toEqual({
      data: samplePayload,
      error: undefined,
      isLoading: false,
      status: 'ready',
    });
  });

  it('returns loading instead of stale messages when requestKey changes', () => {
    const nextKey = JSON.stringify(['tpc_2', null, null]);
    expect(selectTopicPreviewView({ cache: cached, requestKey: nextKey })).toEqual({
      data: undefined,
      error: undefined,
      isLoading: true,
      status: 'loading',
    });
  });

  it('returns error without stale data when a request fails', () => {
    const err = new Error('boom');
    const nextKey = JSON.stringify(['tpc_2', null, null]);
    expect(selectTopicPreviewView({ cache: cached, error: err, requestKey: nextKey })).toEqual({
      data: undefined,
      error: err,
      isLoading: false,
      status: 'error',
    });
  });
});

const targetOf = (id: string, aroundMessageId?: string): TopicPreviewTarget => ({
  aroundMessageId,
  highlightQuery: aroundMessageId ? 'q' : undefined,
  title: `Topic ${id}`,
  topicId: id,
});

const payloadOf = (id: string): TopicPreviewPayload => ({
  ...samplePayload!,
  topic: { ...samplePayload!.topic, id },
});

describe('selectPreviewPreloadTargets', () => {
  it('prioritizes forward and backward neighbors around active target, then top fold, deduped', () => {
    const list = ['1', '2', '3', '4', '5', '6', '7', '8'].map((id) => targetOf(id));
    const selected = selectPreviewPreloadTargets(list, targetOf('4'));
    expect(selected.map((t) => t.topicId)).toEqual(['5', '6', '3', '2', '1']);
  });

  it('fills the top initial count when no active target matches', () => {
    const list = ['1', '2', '3', '4', '5', '6', '7', '8'].map((id) => targetOf(id));
    expect(selectPreviewPreloadTargets(list, undefined).map((t) => t.topicId)).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ]);
  });

  it('deduplicates targets with identical preview keys', () => {
    const list = [targetOf('1'), targetOf('1'), targetOf('2', 'm1'), targetOf('2', 'm1')];
    expect(selectPreviewPreloadTargets(list, targetOf('1')).map((t) => t.topicId)).toEqual(['2']);
  });
});

describe('createTopicPreviewStore', () => {
  it('caches resolved fetches and skips duplicate calls for the same key', async () => {
    const fetcher = vi.fn(async ({ topicId }: { topicId: string }) => payloadOf(topicId));
    const store = createTopicPreviewStore(fetcher);
    const key = buildTopicPreviewKey(targetOf('tpc_1'))!;
    const subscriber = vi.fn();
    const unsubscribe = store.subscribe(subscriber);

    const first = await store.fetch(key, { topicId: 'tpc_1' });
    const second = await store.fetch(key, { topicId: 'tpc_1' });

    expect(first).toEqual(payloadOf('tpc_1'));
    expect(second).toEqual(first);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(subscriber).toHaveBeenCalledWith(key);
    expect(store.get(key)).toEqual({ data: first, key });

    // Force bypasses cache (used by explicit retry).
    await store.fetch(key, { topicId: 'tpc_1' }, { force: true });
    expect(fetcher).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('deduplicates in-flight requests between preload and interactive fetch', async () => {
    let resolveFetch!: (value: TopicPreviewPayload) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<TopicPreviewPayload>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const store = createTopicPreviewStore(fetcher);
    const key = buildTopicPreviewKey(targetOf('tpc_2'))!;

    const preloadPromise = store.preload([targetOf('tpc_2')]);
    const fetchPromise = store.fetch(key, { topicId: 'tpc_2' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    resolveFetch(payloadOf('tpc_2'));
    await preloadPromise;
    await expect(fetchPromise).resolves.toEqual(payloadOf('tpc_2'));
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('bounds preload concurrency and stops draining queued items on abort', async () => {
    let active = 0;
    let peak = 0;
    const resolvers = new Map<string, (value: TopicPreviewPayload) => void>();
    const fetcher = vi.fn(({ topicId }: { topicId: string }) => {
      active += 1;
      peak = Math.max(peak, active);
      return new Promise<TopicPreviewPayload>((resolve) => {
        resolvers.set(topicId, (value) => {
          active -= 1;
          resolve(value);
        });
      });
    });
    const store = createTopicPreviewStore(fetcher);
    const controller = new AbortController();

    const preloadPromise = store.preload(
      [targetOf('a'), targetOf('b'), targetOf('c'), targetOf('d')],
      { concurrency: 2, signal: controller.signal },
    );

    expect(peak).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);

    controller.abort();
    resolvers.get('a')!(payloadOf('a'));
    resolvers.get('b')!(payloadOf('b'));
    await preloadPromise;

    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(store.get(buildTopicPreviewKey(targetOf('c'))!)).toBeUndefined();
  });

  it('swallows preload errors without poisoning cache and evicts oldest LRU entry', async () => {
    let failNext = true;
    const fetcher = vi.fn(async ({ topicId }: { topicId: string }) => {
      if (topicId === 'bad' && failNext) {
        failNext = false;
        throw new Error('network error');
      }
      return payloadOf(topicId);
    });
    const store = createTopicPreviewStore(fetcher);

    await store.preload([targetOf('bad')]);
    const badKey = buildTopicPreviewKey(targetOf('bad'))!;
    expect(store.get(badKey)).toBeUndefined();

    // Retrying succeeds because failed preload was never cached.
    await expect(store.fetch(badKey, { topicId: 'bad' })).resolves.toEqual(payloadOf('bad'));

    for (let i = 0; i <= TOPIC_PREVIEW_CACHE_LIMIT; i += 1) {
      await store.fetch(buildTopicPreviewKey(targetOf(`k_${i}`))!, { topicId: `k_${i}` });
    }
    expect(store.cache.size).toBe(TOPIC_PREVIEW_CACHE_LIMIT);
    expect(store.get(badKey)).toBeUndefined();
  });

  it('enforces preload concurrency across overlapping calls even after the first wave aborts', async () => {
    let active = 0;
    let peak = 0;
    const resolvers = new Map<string, (value: TopicPreviewPayload) => void>();
    const fetcher = vi.fn(({ topicId }: { topicId: string }) => {
      active += 1;
      peak = Math.max(peak, active);
      return new Promise<TopicPreviewPayload>((resolve) => {
        resolvers.set(topicId, (value) => {
          active -= 1;
          resolve(value);
        });
      });
    });
    const store = createTopicPreviewStore(fetcher);
    const firstWaveController = new AbortController();

    const firstWave = store.preload([targetOf('a'), targetOf('b')], {
      concurrency: 2,
      signal: firstWaveController.signal,
    });
    expect(peak).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);

    firstWaveController.abort();
    const secondWave = store.preload([targetOf('c'), targetOf('d')], { concurrency: 2 });
    expect(peak).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(2);

    const flushMicrotasks = async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    };

    resolvers.get('a')!(payloadOf('a'));
    await flushMicrotasks();
    expect(peak).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(3);

    resolvers.get('b')!(payloadOf('b'));
    await firstWave;
    await flushMicrotasks();
    expect(peak).toBe(2);
    expect(fetcher).toHaveBeenCalledTimes(4);

    resolvers.get('c')!(payloadOf('c'));
    resolvers.get('d')!(payloadOf('d'));
    await secondWave;
    expect(peak).toBe(2);
  });
});

describe('retryTopicPreview', () => {
  it('passes throwOnError: false and swallows rejections from failed retries or mutate races', async () => {
    const store = createTopicPreviewStore(async () => {
      throw new Error('still offline');
    });
    const mutate = vi.fn(
      async (
        updater?: () => Promise<TopicPreviewCacheEntry>,
        opts?: { revalidate?: boolean; throwOnError?: boolean },
      ) => {
        expect(opts).toEqual({ revalidate: false, throwOnError: false });
        try {
          return await updater?.();
        } catch (error) {
          if (opts?.throwOnError !== false) throw error;
          return undefined;
        }
      },
    );

    const key = buildTopicPreviewKey(targetOf('tpc_err'))!;
    await expect(
      retryTopicPreview({
        debouncedKey: key,
        mutate,
        parsed: { topicId: 'tpc_err' },
        store,
      }),
    ).resolves.toBeUndefined();
    expect(mutate).toHaveBeenCalledTimes(1);

    const throwingMutate = vi.fn(async () => {
      throw new Error('race error');
    });
    await expect(
      retryTopicPreview({
        debouncedKey: key,
        mutate: throwingMutate,
        parsed: { topicId: 'tpc_err' },
        store,
      }),
    ).resolves.toBeUndefined();
  });
});
