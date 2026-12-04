import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Items the topic list mounts up front, and how many more each reveal adds.
 * Scaled up from Dashboard's `ROW_BATCH` (20): a sidebar card row costs far
 * less than a dashboard widget row, and issue #24074 shows thousands of topics
 * mounted at once freeze the page for seconds. 200 per reveal keeps each
 * commitment a few frames wide while the list grows to its full length.
 */
export const TOPIC_WINDOW_BATCH = 200;

/**
 * Reveal a long topic list in batches as the user scrolls toward its end, so a
 * list of thousands of topics stays cheap to mount but is never cut off
 * (issue #24074: the sidebar mapped every topic into a mounted item).
 * Attach `sentinelRef` to an element after the last rendered item; it is only
 * rendered while `hasMore` holds.
 */
export const useTopicWindowing = (total: number, enabled: boolean) => {
  const [shown, setShown] = useState(() => Math.min(TOPIC_WINDOW_BATCH, total));
  const observerRef = useRef<IntersectionObserver | undefined>(undefined);

  const sentinelRef = useCallback((node: HTMLElement | null) => {
    observerRef.current?.disconnect();
    observerRef.current = undefined;
    if (!node || typeof IntersectionObserver === 'undefined') return;
    // The scroll container is the sidebar body, so the default (viewport) root
    // still sees the sentinel as hidden until the body is scrolled to it.
    observerRef.current = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setShown((count) => count + TOPIC_WINDOW_BATCH);
      }
    });
    observerRef.current.observe(node);
  }, []);

  useEffect(() => () => observerRef.current?.disconnect(), []);

  const count = enabled ? Math.min(shown, total) : total;
  return { count, hasMore: enabled && count < total, sentinelRef };
};
