import { useEffect } from 'react';

import {
  CONVERSATION_SCROLL_CLAIM_EVENT,
  findLocateTargetElement,
  MESSAGE_LOCATE_SETTLED_EVENT,
} from '@/features/Portal/TopicComments/messageLocator';
import { scrollRangeIntoView } from '@/utils/findInDom';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import {
  clearTopicSearchHighlights,
  findKeywordRanges,
  paintTopicSearchHighlights,
  supportsHighlightApi,
} from './conversationHighlights';

const FLASH_STEP_MS = 220;
const FLASH_PULSE_COUNT = 3;
// Virtualized `?locate=` scrolling regularly takes >1s on long topics; keep a wider fallback when waiting on a target message.
const FLASH_SETTLE_FALLBACK_MS = 2500;
const FLASH_NO_LOCATE_FALLBACK_MS = 350;

const findScrollableContainer = (range: Range): HTMLElement | null => {
  let node = range.startContainer.parentElement;
  while (node) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
      return node;
    }
    node = node.parentElement;
  }
  return document.querySelector<HTMLElement>(`.${VLIST_CLASS_NAME}`);
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

type FlashPhase = 'idle' | 'off' | 'on';

/**
 * Marks the keyword in the rendered conversation rows while the search pane is
 * visible, and repaints whenever rows mount, stream, or unmount.
 *
 * When `flashNonce` is supplied (search jumps), waits for locate scrolling to
 * settle (or a short fallback), optionally scrolls the active match into view,
 * and pulses the active keyword highlight 3 times before settling on steady active.
 */
export const useConversationHighlight = ({
  activeMessageId,
  enabled,
  flashNonce,
  keyword,
  scrollToActiveMatch = false,
}: {
  activeMessageId?: string;
  enabled: boolean;
  flashNonce?: number;
  keyword: string;
  scrollToActiveMatch?: boolean;
}) => {
  useEffect(() => {
    if (!enabled || !keyword.trim() || !supportsHighlightApi()) return;

    let frame: number | undefined;
    let fallbackTimer: number | undefined;
    let flashTimers: number[] = [];
    let flashPhase: FlashPhase = 'idle';
    let flashStarted = false;
    let flashPending = false;
    let lastActive: Range[] = [];
    let disposed = false;

    const paint = () => {
      frame = undefined;
      if (disposed) return;
      const activeElement = activeMessageId ? findLocateTargetElement(activeMessageId) : null;
      const all: Range[] = [];
      const nonActive: Range[] = [];
      const active: Range[] = [];
      for (const root of document.querySelectorAll(`.${VLIST_CLASS_NAME}`)) {
        for (const range of findKeywordRanges(root, keyword)) {
          all.push(range);
          if (activeElement?.contains(range.startContainer)) {
            active.push(range);
          } else {
            nonActive.push(range);
          }
        }
      }
      lastActive = active;

      if (flashPhase === 'on') {
        paintTopicSearchHighlights(nonActive, [], active);
      } else if (flashPhase === 'off') {
        paintTopicSearchHighlights(nonActive, [], []);
      } else {
        paintTopicSearchHighlights(all, active, []);
      }

      if (flashPending && active.length > 0) {
        startFlash(active);
      }
    };

    const startFlash = (activeRanges: Range[]) => {
      if (disposed || flashStarted || activeRanges.length === 0) return;
      flashStarted = true;
      flashPending = false;
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }

      if (scrollToActiveMatch) {
        const scroller = findScrollableContainer(activeRanges[0]);
        if (scroller) {
          scroller.dispatchEvent(new CustomEvent(CONVERSATION_SCROLL_CLAIM_EVENT));
          scrollRangeIntoView(activeRanges[0], scroller);
        }
      }

      if (prefersReducedMotion()) {
        flashPhase = 'idle';
        paint();
        return;
      }

      // `::highlight()` does not support `@keyframes`, so step through 3 bright/off
      // cycles in JS while MutationObserver repaints respect `flashPhase`.
      const totalSteps = FLASH_PULSE_COUNT * 2;
      flashPhase = 'on';
      paint();

      for (let step = 1; step < totalSteps; step += 1) {
        const phase: FlashPhase = step % 2 === 1 ? 'off' : 'on';
        flashTimers.push(
          window.setTimeout(() => {
            if (disposed) return;
            flashPhase = phase;
            paint();
          }, step * FLASH_STEP_MS),
        );
      }
      flashTimers.push(
        window.setTimeout(() => {
          if (disposed) return;
          flashPhase = 'idle';
          paint();
        }, totalSteps * FLASH_STEP_MS),
      );
    };

    const triggerOrDeferFlash = () => {
      if (disposed || flashStarted) return;
      if (lastActive.length > 0) {
        startFlash(lastActive);
      } else {
        flashPending = true;
      }
    };

    const clearFlashTimers = () => {
      for (const timer of flashTimers) window.clearTimeout(timer);
      flashTimers = [];
    };

    const handleLocateSettled = (event: Event) => {
      const detail = (event as CustomEvent<{ messageId?: string }>).detail;
      if (activeMessageId && detail?.messageId !== activeMessageId) return;
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      // If fallback ran before locate scrolling finished, restart so scrolling the keyword
      // into view and flashing happen after the virtualized list settles on the target message.
      if (flashStarted) {
        clearFlashTimers();
        flashStarted = false;
        flashPhase = 'idle';
      }
      paint();
      triggerOrDeferFlash();
    };

    const schedule = () => {
      frame ??= requestAnimationFrame(paint);
    };

    paint();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { characterData: true, childList: true, subtree: true });

    if (flashNonce !== undefined) {
      window.addEventListener(MESSAGE_LOCATE_SETTLED_EVENT, handleLocateSettled);
      fallbackTimer = window.setTimeout(
        () => {
          fallbackTimer = undefined;
          paint();
          triggerOrDeferFlash();
        },
        activeMessageId ? FLASH_SETTLE_FALLBACK_MS : FLASH_NO_LOCATE_FALLBACK_MS,
      );
    }

    return () => {
      disposed = true;
      observer.disconnect();
      if (flashNonce !== undefined) {
        window.removeEventListener(MESSAGE_LOCATE_SETTLED_EVENT, handleLocateSettled);
      }
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      clearFlashTimers();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTopicSearchHighlights();
    };
  }, [activeMessageId, enabled, flashNonce, keyword, scrollToActiveMatch]);
};
