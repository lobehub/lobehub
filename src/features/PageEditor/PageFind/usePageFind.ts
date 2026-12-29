import {
  type BlockLocator,
  FindIndex,
  getBlockLocator,
  type IEditor,
  watchBlockLocator,
} from '@lobehub/editor';
import type { LexicalEditor } from 'lexical';
import type { RefObject } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  clearHighlights,
  findKeywordRanges,
  requestReveal,
  scrollRangeIntoView,
  setHighlightRanges,
} from '@/utils/findInDom';

import {
  collectVirtualMatches,
  resolveNextVirtualIndex,
  type VirtualFindMatch,
} from './virtualPageFind';

export const PAGE_FIND_HIGHLIGHT = {
  active: 'lobe-page-find-active',
  all: 'lobe-page-find',
} as const;

// Document comments use priorities 1..3 (DocumentComments/anchor/highlights.ts);
// keep page find above them so active/all search matches stay visible over commented text.
const HIGHLIGHT_PRIORITY = { active: 5, all: 4 } as const;

interface UsePageFindOptions {
  /** Page editor kernel so virtualized bodies can search offscreen blocks via `FindIndex`. */
  editor?: IEditor;
  /** The find bar is open; closing it clears every highlight. */
  enabled: boolean;
  keyword: string;
  /** The page body host searched for matches (an element so remounts restart the search). */
  root: HTMLElement | null;
  /** Scroll container holding the page body. */
  scrollContainerRef: RefObject<HTMLElement | null>;
}

/**
 * Find-in-page over the PageEditor body using the CSS Custom Highlight API so
 * matches survive Lexical edits and never mutate the document DOM.
 *
 * On standard pages it walks the rendered DOM under `root`. On virtualized
 * pages (behind `large_document`) it counts every match across the full Lexical
 * state via `FindIndex`, repaints highlights on mounted islands as the user
 * scrolls, and reveals offscreen blocks through `BlockLocator` when jumping.
 */
export const usePageFind = ({
  editor,
  enabled,
  keyword,
  root,
  scrollContainerRef,
}: UsePageFindOptions) => {
  const [count, setCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  // Steps and repaints read the active match synchronously ahead of re-render.
  const activeIndexRef = useRef(0);
  const stepHandlerRef = useRef<((delta: 1 | -1) => void) | null>(null);
  const revealTokenRef = useRef(0);

  const scrollMatchIntoView = useCallback(
    (range: Range, fallbackContainer: HTMLElement | null, token?: number) => {
      const scrollContainer = scrollContainerRef.current ?? fallbackContainer;
      if (!scrollContainer) return;

      requestReveal(range);
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (token !== undefined && token !== revealTokenRef.current) return;
          if (range.startContainer.isConnected) {
            scrollRangeIntoView(range, scrollContainer, { behavior: 'auto' });
          }
        }),
      );
    },
    [scrollContainerRef],
  );

  useEffect(() => {
    const needle = keyword.trim();
    if (!enabled || !needle) {
      stepHandlerRef.current = null;
      activeIndexRef.current = 0;
      setCount(0);
      setActiveIndex(0);
      clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
      return;
    }

    let disposed = false;
    let activeLexical: LexicalEditor | null = null;
    let currentLexical: LexicalEditor | null = null;
    let currentLocator: BlockLocator | null = null;
    let currentVirtual = false;
    let started = false;
    let stopWatchLocator: (() => void) | undefined;
    let stopMode: (() => void) | undefined;

    const startStandard = (): (() => void) => {
      if (!root) {
        stepHandlerRef.current = null;
        activeIndexRef.current = 0;
        setCount(0);
        setActiveIndex(0);
        clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
        return () => {};
      }

      let ranges: Range[] = [];
      let frame: number | undefined;
      const collect = () => findKeywordRanges(root, needle, { includeEditable: true });

      const paintActive = (index: number, scroll: boolean) => {
        const range = ranges[index];
        setHighlightRanges(
          PAGE_FIND_HIGHLIGHT.active,
          range ? [range] : [],
          HIGHLIGHT_PRIORITY.active,
        );
        if (scroll && range) scrollMatchIntoView(range, root);
      };

      // A new keyword starts at its first match and jumps straight into view.
      ranges = collect();
      setHighlightRanges(PAGE_FIND_HIGHLIGHT.all, ranges, HIGHLIGHT_PRIORITY.all);
      setCount(ranges.length);
      activeIndexRef.current = 0;
      setActiveIndex(0);
      paintActive(0, true);

      stepHandlerRef.current = (delta) => {
        const total = ranges.length;
        if (total === 0) return;
        const next = (activeIndexRef.current + delta + total) % total;
        activeIndexRef.current = next;
        setActiveIndex(next);
        paintActive(next, true);
      };

      // Later DOM mutations (typing, collab updates) recount without stealing scroll.
      const repaint = () => {
        frame = undefined;
        ranges = collect();
        const next = Math.min(activeIndexRef.current, Math.max(ranges.length - 1, 0));
        setHighlightRanges(PAGE_FIND_HIGHLIGHT.all, ranges, HIGHLIGHT_PRIORITY.all);
        setCount(ranges.length);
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
        stepHandlerRef.current = null;
        clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
      };
    };

    const startVirtualized = (lexical: LexicalEditor, locator: BlockLocator): (() => void) => {
      const index = new FindIndex(lexical);
      let matches: VirtualFindMatch[] = collectVirtualMatches(index.blocks, needle);
      let paintFrame: number | undefined;
      let editFrame: number | undefined;

      const paintMounted = (activeIdx: number): Range | null => {
        const activeMatch = matches[activeIdx];
        const allRanges: Range[] = [];
        let activeRange: Range | null = null;
        const seenBlocks = new Set<string>();

        for (const match of matches) {
          if (seenBlocks.has(match.blockId)) continue;
          seenBlocks.add(match.blockId);

          const element = locator.element(match.blockId);
          if (!element) continue;

          const blockRanges = findKeywordRanges(element, needle, { includeEditable: true });
          for (const range of blockRanges) allRanges.push(range);

          if (activeMatch && activeMatch.blockId === match.blockId && blockRanges.length > 0) {
            activeRange =
              blockRanges[Math.min(activeMatch.indexInBlock, blockRanges.length - 1)] ?? null;
          }
        }

        setHighlightRanges(PAGE_FIND_HIGHLIGHT.all, allRanges, HIGHLIGHT_PRIORITY.all);
        setHighlightRanges(
          PAGE_FIND_HIGHLIGHT.active,
          activeRange ? [activeRange] : [],
          HIGHLIGHT_PRIORITY.active,
        );
        return activeRange;
      };

      const revealAndScroll = (targetIdx: number) => {
        const token = ++revealTokenRef.current;
        const target = matches[targetIdx];
        if (!target) {
          paintMounted(targetIdx);
          return;
        }

        const fallbackContainer = locator.container ?? root;
        const mountedRange = paintMounted(targetIdx);
        if (locator.element(target.blockId)) {
          if (mountedRange) scrollMatchIntoView(mountedRange, fallbackContainer, token);
          return;
        }

        void locator.reveal(target.blockId, { behavior: 'auto', block: 'center' }).then(() => {
          if (disposed || token !== revealTokenRef.current) return;
          const revealedRange = paintMounted(targetIdx);
          if (revealedRange) scrollMatchIntoView(revealedRange, fallbackContainer, token);
        });
      };

      setCount(matches.length);
      activeIndexRef.current = 0;
      setActiveIndex(0);
      if (matches.length > 0) {
        revealAndScroll(0);
      } else {
        clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
      }

      stepHandlerRef.current = (delta) => {
        const total = matches.length;
        if (total === 0) return;
        const next = (activeIndexRef.current + delta + total) % total;
        activeIndexRef.current = next;
        setActiveIndex(next);
        revealAndScroll(next);
      };

      // Scrolling mounts/unmounts virtualized islands: repaint visible hits only.
      const stopLocator = locator.subscribe(() => {
        paintFrame ??= requestAnimationFrame(() => {
          paintFrame = undefined;
          paintMounted(activeIndexRef.current);
        });
      });

      // Document edits update counts across all blocks without stealing scroll.
      const stopIndex = index.watch(() => {
        editFrame ??= requestAnimationFrame(() => {
          editFrame = undefined;
          if (!index.refresh()) return;
          const previous = matches[activeIndexRef.current];
          matches = collectVirtualMatches(index.blocks, needle);
          const next = resolveNextVirtualIndex(matches, previous, activeIndexRef.current);
          activeIndexRef.current = next;
          setCount(matches.length);
          setActiveIndex(next);
          paintMounted(next);
        });
      });

      return () => {
        revealTokenRef.current++;
        stopIndex();
        stopLocator();
        if (paintFrame !== undefined) cancelAnimationFrame(paintFrame);
        if (editFrame !== undefined) cancelAnimationFrame(editFrame);
        stepHandlerRef.current = null;
        clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
      };
    };

    const syncSurface = () => {
      if (disposed) return;

      const nextLexical = editor?.getLexicalEditor?.() ?? null;
      if (nextLexical !== currentLexical) {
        stopWatchLocator?.();
        currentLexical = nextLexical;
        stopWatchLocator = nextLexical ? watchBlockLocator(nextLexical, syncSurface) : undefined;
      }

      const nextLocator = nextLexical ? getBlockLocator(nextLexical) : null;
      const nextVirtual = Boolean(nextLocator?.virtual);
      if (
        started &&
        nextLexical === activeLexical &&
        nextLocator === currentLocator &&
        nextVirtual === currentVirtual
      ) {
        return;
      }

      stopMode?.();
      revealTokenRef.current++;
      activeLexical = nextLexical;
      currentLocator = nextLocator;
      currentVirtual = nextVirtual;
      started = true;

      stopMode =
        nextLexical && nextLocator?.virtual
          ? startVirtualized(nextLexical, nextLocator)
          : startStandard();
    };

    editor?.on?.('initialized', syncSurface);
    syncSurface();

    return () => {
      disposed = true;
      revealTokenRef.current++;
      editor?.off?.('initialized', syncSurface);
      stopWatchLocator?.();
      stopMode?.();
      stepHandlerRef.current = null;
      clearHighlights(Object.values(PAGE_FIND_HIGHLIGHT));
    };
  }, [editor, enabled, keyword, root, scrollMatchIntoView]);

  const step = useCallback((delta: 1 | -1) => {
    stepHandlerRef.current?.(delta);
  }, []);

  return { activeIndex, count, step };
};
