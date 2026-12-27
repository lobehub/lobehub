import { type RefObject, useCallback, useEffect } from 'react';
import { type VListHandle } from 'virtua';

import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

/** Distance from the bottom (px) at which the next page is requested. */
export const LOAD_MORE_THRESHOLD_PX = 240;

/** Frames to wait for the list to measure its viewport (drawer open animation). */
const MAX_MEASURE_FRAMES = 30;

type ScrollMetrics = Pick<VListHandle, 'scrollOffset' | 'scrollSize' | 'viewportSize'>;

/**
 * Whether the visible window reaches the end of the rendered rows. An unfilled
 * viewport (rows shorter than the list) counts as reaching the end.
 */
export const isNearListEnd = (
  { scrollOffset, scrollSize, viewportSize }: ScrollMetrics,
  threshold = LOAD_MORE_THRESHOLD_PX,
): boolean => viewportSize > 0 && scrollOffset + viewportSize >= scrollSize - threshold;

interface UseAutoLoadMoreTopicsOptions {
  /** Row count currently rendered; a change re-checks the scroll position. */
  count: number;
  /** False while the drawer is closed or showing search results. */
  enabled: boolean;
  listRef: RefObject<VListHandle | null>;
}

/**
 * Keeps loading topic pages while the list's bottom is in view.
 *
 * The check is driven by the real scroll metrics, never by an assumed page
 * size, and it runs again every time a load settles — so the viewport fills
 * whatever `pageSize` the server returns, and a page that added no new rows
 * (offset paging over a list whose order shifted) moves on to the next one
 * instead of stalling until the user scrolls again.
 *
 * Returns the check itself, to be wired as the list's `onScroll`.
 */
export const useAutoLoadMoreTopics = ({
  count,
  enabled,
  listRef,
}: UseAutoLoadMoreTopicsOptions) => {
  const [hasMore, isLoadingMore, loadMoreError, loadMoreTopics] = useChatStore((s) => [
    topicSelectors.hasMoreTopics(s),
    topicSelectors.isLoadingMoreTopics(s),
    topicSelectors.loadMoreTopicsError(s),
    s.loadMoreTopics,
  ]);

  const canLoad = enabled && hasMore && !isLoadingMore && !loadMoreError;

  const loadMoreIfNearEnd = useCallback(() => {
    const list = listRef.current;
    if (!canLoad || !list || !isNearListEnd(list)) return;

    void loadMoreTopics();
  }, [canLoad, listRef, loadMoreTopics]);

  useEffect(() => {
    if (!canLoad) return;

    let frame = 0;
    let attempts = 0;
    const check = () => {
      const list = listRef.current;
      // The list measures its viewport a few frames after the drawer opens.
      if ((!list || list.viewportSize === 0) && attempts < MAX_MEASURE_FRAMES) {
        attempts += 1;
        frame = requestAnimationFrame(check);
        return;
      }
      loadMoreIfNearEnd();
    };
    frame = requestAnimationFrame(check);

    return () => cancelAnimationFrame(frame);
  }, [canLoad, count, listRef, loadMoreIfNearEnd]);

  return loadMoreIfNearEnd;
};
