import type { RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  clearHighlights,
  findKeywordRanges,
  requestReveal,
  scrollRangeIntoView,
  setHighlightRanges,
} from '@/utils/findInDom';

export const PAGE_FIND_HIGHLIGHT = {
  active: 'lobe-page-find-active',
  all: 'lobe-page-find',
} as const;

// Document comments use priorities 1..3 (DocumentComments/anchor/highlights.ts);
// keep page find above them so active/all search matches stay visible over commented text.
const HIGHLIGHT_PRIORITY = { active: 5, all: 4 } as const;

interface UsePageFindOptions {
  /** The find bar is open; closing it clears every highlight. */
  enabled: boolean;
  keyword: string;
  /** The page body host searched for matches (an element so remounts restart the search). */
  root: HTMLElement | null;
  /** Scroll container holding the page body. */
  scrollContainerRef: RefObject<HTMLElement | null>;
}

/**
 * Find-in-page over the rendered PageEditor body using the CSS Custom Highlight
 * API so matches survive Lexical edits and never mutate the document DOM.
 */
export const usePageFind = ({ enabled, keyword, root, scrollContainerRef }: UsePageFindOptions) => {
  const [count, setCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const rangesRef = useRef<Range[]>([]);
  // Steps and repaints read the active match synchronously ahead of re-render.
  const activeIndexRef = useRef(0);

  const paintActive = useCallback(
    (index: number, scroll: boolean) => {
      const range = rangesRef.current[index];
      setHighlightRanges(
        PAGE_FIND_HIGHLIGHT.active,
        range ? [range] : [],
        HIGHLIGHT_PRIORITY.active,
      );
      if (!scroll || !range) return;
      const scrollContainer = scrollContainerRef.current ?? root;
      if (!scrollContainer) return;

      requestReveal(range);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (range.startContainer.isConnected) {
            scrollRangeIntoView(range, scrollContainer, { behavior: 'auto' });
          }
        }),
      );
    },
    [root, scrollContainerRef],
  );

  useEffect(() => {
    const needle = keyword.trim();
    if (!enabled || !needle || !root) {
      rangesRef.current = [];
      activeIndexRef.current = 0;
      setCount(0);
      setActiveIndex(0);
      return;
    }

    let frame: number | undefined;
    const collect = () => findKeywordRanges(root, needle, { includeEditable: true });

    // A new keyword starts at its first match and jumps straight into view.
    rangesRef.current = collect();
    setHighlightRanges(PAGE_FIND_HIGHLIGHT.all, rangesRef.current, HIGHLIGHT_PRIORITY.all);
    setCount(rangesRef.current.length);
    activeIndexRef.current = 0;
    setActiveIndex(0);
    paintActive(0, true);

    // Later DOM mutations (typing, collab updates) recount without stealing scroll.
    const repaint = () => {
      frame = undefined;
      rangesRef.current = collect();
      const next = Math.min(activeIndexRef.current, Math.max(rangesRef.current.length - 1, 0));
      setHighlightRanges(PAGE_FIND_HIGHLIGHT.all, rangesRef.current, HIGHLIGHT_PRIORITY.all);
      setCount(rangesRef.current.length);
      activeIndexRef.current = next;
      setActiveIndex(next);
      paintActive(next, false);
    };
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(repaint);
    });
    observer.observe(root, { characterData: true, childList: true, subtree: true });

    return () => {
      observer.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
    };
  }, [enabled, keyword, paintActive, root]);

  const step = useCallback(
    (delta: 1 | -1) => {
      const total = rangesRef.current.length;
      if (total === 0) return;
      const next = (activeIndexRef.current + delta + total) % total;
      activeIndexRef.current = next;
      setActiveIndex(next);
      paintActive(next, true);
    },
    [paintActive],
  );

  return { activeIndex, count, step };
};
