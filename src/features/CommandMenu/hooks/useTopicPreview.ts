import { useDebounce } from 'ahooks';
import { useMemo } from 'react';

import { useClientDataSWR } from '@/libs/swr';
import { lambdaClient } from '@/libs/trpc/client';

import type { TopicPreviewTarget } from '../types';

export const TOPIC_PREVIEW_LIMIT = 15;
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
  target: Pick<TopicPreviewTarget, 'aroundMessageId' | 'topicId'> | undefined,
): string | null => {
  if (!target?.topicId) return null;
  return JSON.stringify([target.topicId, target.aroundMessageId ?? null]);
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
  const parsed = useMemo(() => {
    if (!debouncedKey) return undefined;
    const [topicId, aroundMessageId] = JSON.parse(debouncedKey) as [string, string | null];
    return { aroundMessageId: aroundMessageId ?? undefined, topicId };
  }, [debouncedKey]);

  const { data, error, mutate } = useClientDataSWR<TopicPreviewCacheEntry>(
    parsed && debouncedKey ? ['cmdkTopicPreview', debouncedKey] : null,
    async () => ({
      data: await lambdaClient.topic.getTopicPreview.query({
        aroundMessageId: parsed!.aroundMessageId,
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

  // While the debounce timer is still settling on a newly hovered item, show
  // loading for that item instead of flashing the prior topic's messages.
  const view = useMemo(
    () =>
      selectTopicPreviewView({
        cache: immediateKey === debouncedKey ? data : undefined,
        error: immediateKey === debouncedKey ? error : undefined,
        requestKey: immediateKey,
      }),
    [data, debouncedKey, error, immediateKey],
  );

  return { ...view, retry: () => mutate() };
};
