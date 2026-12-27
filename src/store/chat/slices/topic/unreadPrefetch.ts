import type { ChatTopic } from '@/types/topic';

/**
 * Max message prefetches fired per topic-list fetch for freshly-unread topics.
 * Bounds the fan-out after a long-offline boot.
 */
const UNREAD_TOPIC_PREFETCH_LIMIT = 5;

/**
 * The topics of a fetched page that just became unread, whose messages are worth warming. A first
 * load (no previous items) sweeps every unread topic: those runs finished while the app was closed
 * and nothing else will warm them. A guest's Channel run is unread for the guest, not the viewer.
 */
export const topicsToPrefetch = (
  fetchedTopics: ChatTopic[],
  previousItems: ChatTopic[] | undefined,
): ChatTopic[] => {
  const previousStatus = new Map(previousItems?.map((item) => [item.id, item.status]) ?? []);

  return fetchedTopics
    .filter(
      (item) =>
        item.status === 'unread' &&
        !item.channelRun?.forGuest &&
        previousStatus.get(item.id) !== 'unread',
    )
    .slice(0, UNREAD_TOPIC_PREFETCH_LIMIT);
};
