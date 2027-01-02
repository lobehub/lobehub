import { cssVar as lobeCssVar } from '@lobehub/ui';
import { useEffect } from 'react';

import {
  CONVERSATION_SCROLL_CLAIM_EVENT,
  findLocateTargetElement,
  MESSAGE_LOCATE_POSITION_EVENT,
  MESSAGE_LOCATE_SETTLED_EVENT,
} from '@/features/Portal/TopicComments/messageLocator';
import { scrollRangeIntoView } from '@/utils/findInDom';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import {
  clearTopicSearchHighlights,
  findKeywordRanges,
  paintTopicSearchHighlights,
  supportsHighlightApi,
  TOPIC_SEARCH_HIGHLIGHT,
} from './conversationHighlights';

export const FLASH_CYCLE_MS = 400;
export const FLASH_PULSE_COUNT = 3;
export const FLASH_TOTAL_MS = FLASH_CYCLE_MS * FLASH_PULSE_COUNT;
export const FLASH_MIN_ALPHA = 0.06;

const FLASH_STYLE_ATTRIBUTE = 'data-lobe-topic-search-flash';
// Virtualized `?locate=` scrolling regularly takes >1s on long topics; keep a wider fallback when waiting on a target message.
const FLASH_SETTLE_FALLBACK_MS = 2500;
const FLASH_NO_LOCATE_FALLBACK_MS = 350;

export interface FlashFrame {
  bgPct: number;
  fgPct: number;
  peakToken: 'colorWarning' | 'yellow9';
}

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
};

/**
 * Computes one frame of the cosine-eased breathing highlight curve.
 * Starts and finishes on `colorWarning` at full intensity so the handoff to
 * steady `lobe-topic-search-active` has no color or velocity jump.
 */
export const computeFlashFrame = (elapsedMs: number): FlashFrame => {
  const clamped = Math.min(FLASH_TOTAL_MS, Math.max(0, elapsedMs));
  const wave = 0.5 + 0.5 * Math.cos((clamped / FLASH_CYCLE_MS) * Math.PI * 2);
  const intensity = FLASH_MIN_ALPHA + (1 - FLASH_MIN_ALPHA) * wave;
  const peakToken =
    clamped < FLASH_CYCLE_MS / 2 || clamped > (FLASH_PULSE_COUNT - 0.5) * FLASH_CYCLE_MS
      ? 'colorWarning'
      : 'yellow9';

  return {
    bgPct: Math.round(intensity * 100),
    fgPct: Math.round(smoothstep(0.35, 0.72, intensity) * 100),
    peakToken,
  };
};

const buildFlashRule = ({ bgPct, fgPct, peakToken }: FlashFrame): string => {
  const peakVar = peakToken === 'colorWarning' ? lobeCssVar.colorWarning : lobeCssVar.yellow9;
  return `::highlight(${TOPIC_SEARCH_HIGHLIGHT.flash}) { background-color: color-mix(in srgb, ${peakVar} ${bgPct}%, transparent); color: color-mix(in srgb, ${lobeCssVar.colorShadow} ${fgPct}%, ${lobeCssVar.colorText}); }`;
};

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

interface MessageLocatePositionDetail {
  element: HTMLElement;
  messageId: string;
  scroller: HTMLElement;
}

/**
 * Marks the keyword in the rendered conversation rows while the search pane is
 * visible, and repaints whenever rows mount, stream, or unmount.
 *
 * When `flashNonce` is supplied (search jumps), positions the first matched
 * keyword instantaneously on locate, then runs a 60fps cosine-eased breathing
 * pulse on the active keyword text before settling on steady active.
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
    let flashFrameId: number | undefined;
    let flashStyleEl: HTMLStyleElement | undefined;
    let lastFlashKey = '';
    let isFlashing = false;
    let flashStarted = false;
    let flashPending = false;
    let lastNonActive: Range[] = [];
    let lastActive: Range[] = [];
    let disposed = false;

    const removeFlashStyle = () => {
      if (flashStyleEl) {
        flashStyleEl.remove();
        flashStyleEl = undefined;
      }
      lastFlashKey = '';
    };

    const ensureFlashStyle = (): HTMLStyleElement => {
      if (!flashStyleEl) {
        flashStyleEl = document.createElement('style');
        flashStyleEl.setAttribute(FLASH_STYLE_ATTRIBUTE, 'true');
        document.head.append(flashStyleEl);
      }
      return flashStyleEl;
    };

    const clearFlashAnimation = () => {
      if (flashFrameId !== undefined) {
        cancelAnimationFrame(flashFrameId);
        flashFrameId = undefined;
      }
      isFlashing = false;
      removeFlashStyle();
    };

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
      lastNonActive = nonActive;
      lastActive = active;

      if (isFlashing) {
        paintTopicSearchHighlights(nonActive, [], active);
      } else {
        paintTopicSearchHighlights(all, active, []);
      }

      if (flashPending && active.length > 0) {
        startFlash(active);
      }
    };

    const applyFlashFrame = (spec: FlashFrame) => {
      const key = `${spec.peakToken}:${spec.bgPct}:${spec.fgPct}`;
      if (key === lastFlashKey) return;
      lastFlashKey = key;
      ensureFlashStyle().textContent = buildFlashRule(spec);
      // Re-register cached ranges so Chromium's highlight painter invalidates
      // and paints every intermediate color-mix step without re-walking the DOM.
      paintTopicSearchHighlights(lastNonActive, [], lastActive);
    };

    const runPulses = () => {
      if (disposed) return;
      // `::highlight()` does not support `@keyframes` across browsers, so drive
      // a 60fps cosine-eased breathing curve with one dedicated style rule.
      isFlashing = true;
      const startedAt = performance.now();
      applyFlashFrame(computeFlashFrame(0));

      const tick = () => {
        if (disposed) return;
        const elapsed = performance.now() - startedAt;
        if (elapsed >= FLASH_TOTAL_MS) {
          flashFrameId = undefined;
          isFlashing = false;
          removeFlashStyle();
          paint();
          return;
        }
        applyFlashFrame(computeFlashFrame(elapsed));
        flashFrameId = requestAnimationFrame(tick);
      };
      flashFrameId = requestAnimationFrame(tick);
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
          scrollRangeIntoView(activeRanges[0], scroller, { behavior: 'instant' });
        }
      }

      if (prefersReducedMotion()) {
        isFlashing = false;
        removeFlashStyle();
        paint();
        return;
      }

      runPulses();
    };

    const triggerOrDeferFlash = () => {
      if (disposed || flashStarted) return;
      if (lastActive.length > 0) {
        startFlash(lastActive);
      } else {
        flashPending = true;
      }
    };

    const handleLocatePosition = (event: Event) => {
      const detail = (event as CustomEvent<MessageLocatePositionDetail>).detail;
      if (!detail || (activeMessageId && detail.messageId !== activeMessageId)) return;
      const ranges = findKeywordRanges(detail.element, keyword);
      if (ranges.length === 0) return;
      scrollRangeIntoView(ranges[0], detail.scroller, { behavior: 'instant' });
      event.preventDefault();
    };

    const detachLocateListeners = () => {
      if (flashNonce === undefined) return;
      if (scrollToActiveMatch) {
        window.removeEventListener(MESSAGE_LOCATE_POSITION_EVENT, handleLocatePosition);
      }
      window.removeEventListener(MESSAGE_LOCATE_SETTLED_EVENT, handleLocateSettled);
    };

    const handleLocateSettled = (event: Event) => {
      const detail = (event as CustomEvent<{ messageId?: string }>).detail;
      if (activeMessageId && detail?.messageId !== activeMessageId) return;
      // Consume locate listeners once the initial search locate finishes so later
      // comment-anchor or reply-quote navigations on the same message are untouched.
      detachLocateListeners();
      if (fallbackTimer !== undefined) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      // If fallback ran before locate scrolling finished, restart so positioning
      // and breathing happen after the virtualized list settles on the target message.
      if (flashStarted) {
        clearFlashAnimation();
        flashStarted = false;
      }
      paint();
      // Suppress the whole-message container locate flash when keyword text
      // inside the target message owns the visual flash.
      if (lastActive.length > 0) event.preventDefault();
      triggerOrDeferFlash();
    };

    const schedule = () => {
      frame ??= requestAnimationFrame(paint);
    };

    paint();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, { characterData: true, childList: true, subtree: true });

    if (flashNonce !== undefined) {
      if (scrollToActiveMatch) {
        window.addEventListener(MESSAGE_LOCATE_POSITION_EVENT, handleLocatePosition);
      }
      window.addEventListener(MESSAGE_LOCATE_SETTLED_EVENT, handleLocateSettled);
      fallbackTimer = window.setTimeout(
        () => {
          fallbackTimer = undefined;
          if (!activeMessageId) detachLocateListeners();
          paint();
          triggerOrDeferFlash();
        },
        activeMessageId ? FLASH_SETTLE_FALLBACK_MS : FLASH_NO_LOCATE_FALLBACK_MS,
      );
    }

    return () => {
      disposed = true;
      observer.disconnect();
      detachLocateListeners();
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
      clearFlashAnimation();
      if (frame !== undefined) cancelAnimationFrame(frame);
      clearTopicSearchHighlights();
    };
  }, [activeMessageId, enabled, flashNonce, keyword, scrollToActiveMatch]);
};
