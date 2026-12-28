import { useDebounce } from 'ahooks';
import { useEffect, useMemo } from 'react';

import { useSingleton } from '@/hooks/useSingleton';
import { useClientDataSWR } from '@/libs/swr';
import { lambdaClient } from '@/libs/trpc/client';

import type { TopicPreviewTarget } from '../types';

export const TOPIC_PREVIEW_LIMIT = 15;
export const TOPIC_PREVIEW_CACHE_LIMIT = 50;
const TOPIC_PREVIEW_DEBOUNCE_MS = 80;

export type TopicPreviewPayload = Awaited<
  ReturnType<typeof lambdaClient.topic.getTopicPreview.query>
>;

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

/**
 * Resolves the cache entry for the currently selected preview target.
 * Live SWR data for the active debounced key always wins; when switching back
 * to a topic already fetched in this palette session, return it immediately
 * so the pane never flashes a skeleton during the 80ms debounce window.
 */
export const resolveTopicPreviewCache = ({
  debouncedKey,
  immediateKey,
  sessionCache,
  swrData,
}: {
  debouncedKey: string | null;
  immediateKey: string | null;
  sessionCache: ReadonlyMap<string, TopicPreviewPayload>;
  swrData?: TopicPreviewCacheEntry;
}): TopicPreviewCacheEntry | undefined => {
  if (!immediateKey) return undefined;
  if (immediateKey === debouncedKey && swrData?.key === immediateKey) {
    return swrData;
  }
  if (sessionCache.has(immediateKey)) {
    return { data: sessionCache.get(immediateKey)!, key: immediateKey };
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

export const useTopicPreview = (target: TopicPreviewTarget | undefined) => {
  const immediateKey = buildTopicPreviewKey(target);
  const debouncedKey = useDebounce(immediateKey, { wait: TOPIC_PREVIEW_DEBOUNCE_MS });
  const sessionCache = useSingleton(() => new Map<string, TopicPreviewPayload>());
  const parsed = useMemo(() => {
    if (!debouncedKey) return undefined;
    const [topicId, aroundMessageId, highlightQuery] = JSON.parse(debouncedKey) as [
      string,
      string | null,
      string | null,
    ];
    return {
      aroundMessageId: aroundMessageId ?? undefined,
      highlightQuery: highlightQuery ?? undefined,
      topicId,
    };
  }, [debouncedKey]);

  const { data, error, mutate } = useClientDataSWR<TopicPreviewCacheEntry>(
    parsed && debouncedKey ? ['cmdkTopicPreview', debouncedKey] : null,
    async () => ({
      data: await lambdaClient.topic.getTopicPreview.query({
        aroundMessageId: parsed!.aroundMessageId,
        highlightQuery: parsed!.highlightQuery,
        limit: TOPIC_PREVIEW_LIMIT,
        topicId: parsed!.topicId,
      }),
      key: debouncedKey!,
    }),
    {
      keepPreviousData: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
    },
  );

  useEffect(() => {
    if (!data) return;
    sessionCache.delete(data.key);
    sessionCache.set(data.key, data.data);
    if (sessionCache.size > TOPIC_PREVIEW_CACHE_LIMIT) {
      const oldestKey = sessionCache.keys().next().value;
      if (oldestKey !== undefined) sessionCache.delete(oldestKey);
    }
  }, [data, sessionCache]);

  // Serve cached previews immediately during debounce while still keeping
  // uncached targets on the loading state so the prior topic never flashes.
  const view = useMemo(
    () =>
      selectTopicPreviewView({
        cache: resolveTopicPreviewCache({
          debouncedKey,
          immediateKey,
          sessionCache,
          swrData: data,
        }),
        error: immediateKey === debouncedKey ? error : undefined,
        requestKey: immediateKey,
      }),
    [data, debouncedKey, error, immediateKey, sessionCache],
  );

  return { ...view, retry: () => mutate() };
};
