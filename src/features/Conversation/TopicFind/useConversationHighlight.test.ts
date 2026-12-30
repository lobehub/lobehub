import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONVERSATION_SCROLL_CLAIM_EVENT,
  MESSAGE_LOCATE_POSITION_EVENT,
  MESSAGE_LOCATE_SETTLED_EVENT,
} from '@/features/Portal/TopicComments/messageLocator';
import * as findInDom from '@/utils/findInDom';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import { TOPIC_SEARCH_HIGHLIGHT } from './conversationHighlights';
import {
  computeFlashFrame,
  FLASH_CYCLE_MS,
  FLASH_MIN_ALPHA,
  FLASH_TOTAL_MS,
  useConversationHighlight,
} from './useConversationHighlight';

const FLASH_SETTLE_FALLBACK_MS = 2500;
const FLASH_NO_LOCATE_FALLBACK_MS = 350;
const FLASH_STYLE_SELECTOR = 'style[data-lobe-topic-search-flash="true"]';

const highlightsMap = new Map<string, { priority?: number; ranges: Range[] }>();

const getRangeTexts = (name: string) =>
  (highlightsMap.get(name)?.ranges ?? []).map((range) => range.toString());

const getFlashStyle = () => document.head.querySelector<HTMLStyleElement>(FLASH_STYLE_SELECTOR);

const setupConversationDom = ({
  activeMessageText = '小红书 active',
  otherMessageText = '小红书 other',
}: {
  activeMessageText?: string;
  otherMessageText?: string;
} = {}) => {
  const vlist = document.createElement('div');
  vlist.className = VLIST_CLASS_NAME;

  const activeMsg = document.createElement('div');
  activeMsg.dataset.messageId = 'msg-target';
  activeMsg.textContent = activeMessageText;

  const otherMsg = document.createElement('div');
  otherMsg.dataset.messageId = 'msg-other';
  otherMsg.textContent = otherMessageText;

  vlist.append(activeMsg, otherMsg);
  document.body.append(vlist);

  return { activeMsg, otherMsg, vlist };
};

const stubMatchMedia = (reducedMotion: boolean) => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      dispatchEvent: vi.fn(),
      matches: query.includes('prefers-reduced-motion: reduce') ? reducedMotion : false,
      media: query,
      onchange: null,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
};

describe('computeFlashFrame', () => {
  it('follows a smooth cosine breathing curve that starts and ends on colorWarning at 100%', () => {
    expect(computeFlashFrame(0)).toEqual({
      bgPct: 100,
      fgPct: 100,
      peakToken: 'colorWarning',
    });
    expect(computeFlashFrame(FLASH_CYCLE_MS / 2)).toEqual({
      bgPct: Math.round(FLASH_MIN_ALPHA * 100),
      fgPct: 0,
      peakToken: 'yellow9',
    });

    const quarter = computeFlashFrame(FLASH_CYCLE_MS / 4);
    expect(quarter.bgPct).toBeGreaterThan(20);
    expect(quarter.bgPct).toBeLessThan(80);
    expect(quarter.fgPct).toBeGreaterThan(0);
    expect(quarter.fgPct).toBeLessThan(100);
    expect(quarter.peakToken).toBe('colorWarning');

    expect(computeFlashFrame(FLASH_CYCLE_MS)).toEqual({
      bgPct: 100,
      fgPct: 100,
      peakToken: 'yellow9',
    });
    expect(computeFlashFrame(FLASH_TOTAL_MS)).toEqual({
      bgPct: 100,
      fgPct: 100,
      peakToken: 'colorWarning',
    });
  });
});

describe('useConversationHighlight', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    highlightsMap.clear();
    document.body.innerHTML = '';
    document.head.querySelectorAll(FLASH_STYLE_SELECTOR).forEach((el) => el.remove());

    class FakeHighlight {
      priority = 0;
      ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }
    }

    vi.stubGlobal('Highlight', FakeHighlight);
    vi.stubGlobal('CSS', {
      highlights: {
        delete: (name: string) => highlightsMap.delete(name),
        get: (name: string) => highlightsMap.get(name),
        set: (name: string, value: { priority?: number; ranges: Range[] }) =>
          highlightsMap.set(name, value),
      },
    });
    stubMatchMedia(false);
    vi.spyOn(findInDom, 'scrollRangeIntoView').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    document.head.querySelectorAll(FLASH_STYLE_SELECTOR).forEach((el) => el.remove());
  });

  it('positions the matched keyword instantaneously on locate-position and skips when missing', () => {
    const { activeMsg, vlist } = setupConversationDom();
    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    const unrelated = new CustomEvent(MESSAGE_LOCATE_POSITION_EVENT, {
      cancelable: true,
      detail: { element: activeMsg, messageId: 'msg-other', scroller: vlist },
    });
    act(() => {
      window.dispatchEvent(unrelated);
    });
    expect(unrelated.defaultPrevented).toBe(false);
    expect(findInDom.scrollRangeIntoView).not.toHaveBeenCalled();

    const positionEvent = new CustomEvent(MESSAGE_LOCATE_POSITION_EVENT, {
      cancelable: true,
      detail: { element: activeMsg, messageId: 'msg-target', scroller: vlist },
    });
    act(() => {
      window.dispatchEvent(positionEvent);
    });
    expect(positionEvent.defaultPrevented).toBe(true);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledWith(expect.any(Range), vlist, {
      behavior: 'instant',
    });

    const missingRoot = document.createElement('div');
    missingRoot.textContent = 'nothing matches';
    const missingEvent = new CustomEvent(MESSAGE_LOCATE_POSITION_EVENT, {
      cancelable: true,
      detail: { element: missingRoot, messageId: 'msg-target', scroller: vlist },
    });
    act(() => {
      window.dispatchEvent(missingEvent);
    });
    expect(missingEvent.defaultPrevented).toBe(false);
  });

  it('drives a cosine-eased rAF breathing highlight on locate settled and restores steady active', () => {
    const eventsOrder: string[] = [];
    const { vlist } = setupConversationDom();
    vlist.addEventListener(CONVERSATION_SCROLL_CLAIM_EVENT, () => {
      eventsOrder.push('claim');
    });
    vi.spyOn(findInDom, 'scrollRangeIntoView').mockImplementation(() => {
      eventsOrder.push('scroll');
    });

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    // Before locate settles, steady highlight shows all + active.
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书', '小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getFlashStyle()).toBeNull();

    // Unrelated message settle event is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-other' } }),
      );
    });
    expect(getFlashStyle()).toBeNull();

    // Target settle event suppresses container flash, claims scroller, snaps instantly, and starts breathing at t=0.
    let settledEvent: CustomEvent<{ messageId: string }> | undefined;
    act(() => {
      settledEvent = new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, {
        cancelable: true,
        detail: { messageId: 'msg-target' },
      });
      window.dispatchEvent(settledEvent);
    });
    expect(settledEvent?.defaultPrevented).toBe(true);
    expect(eventsOrder).toEqual(['claim', 'scroll']);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledWith(expect.any(Range), vlist, {
      behavior: 'instant',
    });
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);
    expect(getFlashStyle()?.textContent).toContain('var(--lobe-color-warning) 100%');

    // Mid fade-down (~100ms): intermediate color-mix percentages.
    act(() => vi.advanceTimersByTime(100));
    const midCss = getFlashStyle()?.textContent ?? '';
    expect(midCss).toMatch(
      /color-mix\(in srgb, var\(--lobe-color-warning\) [2-8]\d%, transparent\)/,
    );
    expect(midCss).toMatch(
      /color-mix\(in srgb, var\(--lobe-color-shadow\) [1-9]\d%, var\(--lobe-color-text\)\)/,
    );

    // Trough (~200ms): near-transparent background and text fallback.
    act(() => vi.advanceTimersByTime(100));
    expect(getFlashStyle()?.textContent).toContain('6%, transparent');
    expect(getFlashStyle()?.textContent).toContain('0%, var(--lobe-color-text)');

    // Interior peak (~400ms): yellow9 at full intensity.
    act(() => vi.advanceTimersByTime(200));
    expect(getFlashStyle()?.textContent).toContain('var(--lobe-yellow-9) 100%');

    // Final bloom (~1150ms): back to colorWarning for seamless handoff.
    act(() => vi.advanceTimersByTime(750));
    expect(getFlashStyle()?.textContent).toContain('var(--lobe-color-warning)');

    // Settle after total 1200ms: remove dynamic style and restore steady active.
    act(() => vi.advanceTimersByTime(100));
    expect(getFlashStyle()).toBeNull();
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书', '小红书']);
  });

  it('does not prevent default on locate settled when keyword has no match in target message', () => {
    setupConversationDom({ activeMessageText: 'no match here' });
    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    const settledEvent = new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, {
      cancelable: true,
      detail: { messageId: 'msg-target' },
    });
    act(() => {
      window.dispatchEvent(settledEvent);
    });

    expect(settledEvent.defaultPrevented).toBe(false);
  });

  it('starts breathing immediately without waiting for scrollend when active range is outside viewport', () => {
    const { vlist } = setupConversationDom();
    vi.spyOn(vlist, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 800, 600));
    vi.spyOn(Range.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900, 60, 20));

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, {
          cancelable: true,
          detail: { messageId: 'msg-target' },
        }),
      );
    });

    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledWith(expect.any(Range), vlist, {
      behavior: 'instant',
    });
    expect(getFlashStyle()).not.toBeNull();
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
  });

  it('waits past 1s for locate settled when activeMessageId is set, then scrolls and flashes once', () => {
    setupConversationDom();
    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => vi.advanceTimersByTime(1000));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(findInDom.scrollRangeIntoView).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(150);
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });

    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
  });

  it('re-scrolls and restarts breathing when locate settled arrives after fallback', () => {
    setupConversationDom();
    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => {
      vi.advanceTimersByTime(FLASH_SETTLE_FALLBACK_MS + 200);
    });
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getFlashStyle()?.textContent).toMatch(
      /color-mix\(in srgb, var\(--lobe-(?:color-warning|yellow-9)\) [67]%, transparent\)/,
    );
    expect(getFlashStyle()?.textContent).toContain('0%, var(--lobe-color-text)');

    // Locate settled arrives late and restarts the breathing cycle at colorWarning 100%.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(2);
    expect(getFlashStyle()?.textContent).toContain('var(--lobe-color-warning) 100%');

    act(() => vi.advanceTimersByTime(FLASH_TOTAL_MS + 50));
    expect(getFlashStyle()).toBeNull();
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
  });

  it('schedules the 350ms fallback timer when no activeMessageId is specified', () => {
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');
    setupConversationDom();
    renderHook(() =>
      useConversationHighlight({
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
      }),
    );

    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), FLASH_NO_LOCATE_FALLBACK_MS);
  });

  it('starts breathing via fallback timer when the locate settled event never fires', () => {
    setupConversationDom();
    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
      }),
    );

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    act(() => {
      vi.advanceTimersByTime(FLASH_SETTLE_FALLBACK_MS);
    });

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
    expect(getFlashStyle()).not.toBeNull();
    expect(findInDom.scrollRangeIntoView).not.toHaveBeenCalled();
  });

  it('defers flashing when the active message mounts after fallback fires', async () => {
    const vlist = document.createElement('div');
    vlist.className = VLIST_CLASS_NAME;
    document.body.append(vlist);

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => vi.advanceTimersByTime(FLASH_SETTLE_FALLBACK_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    const activeMsg = document.createElement('div');
    activeMsg.dataset.messageId = 'msg-target';
    activeMsg.textContent = 'mounted late 小红书';
    vlist.append(activeMsg);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });

    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
  });

  it('skips breathing when prefers-reduced-motion is enabled while still scrolling into view', () => {
    stubMatchMedia(true);
    setupConversationDom();

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });

    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getFlashStyle()).toBeNull();
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书', '小红书']);
  });

  it('keeps active ranges in the flash highlight across MutationObserver repaints', async () => {
    const { vlist } = setupConversationDom();

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
      }),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);

    const streamed = document.createElement('span');
    streamed.textContent = ' streaming';
    vlist.append(streamed);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);
  });

  it('clears animation frames, style element, listeners, and highlights on unmount', () => {
    setupConversationDom();
    const { unmount } = renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(getFlashStyle()).not.toBeNull();
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    unmount();
    expect(getFlashStyle()).toBeNull();
    expect(highlightsMap.size).toBe(0);

    act(() => {
      vi.advanceTimersByTime(FLASH_TOTAL_MS * 2);
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(getFlashStyle()).toBeNull();
    expect(highlightsMap.size).toBe(0);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
  });

  it('detaches locate listeners after the initial search jump settles so later comment navigation is untouched', () => {
    const { activeMsg } = setupConversationDom();
    const scroller = document.createElement('div');

    renderHook(() =>
      useConversationHighlight({
        activeMessageId: 'msg-target',
        enabled: true,
        flashNonce: 1,
        keyword: '小红书',
        scrollToActiveMatch: true,
      }),
    );

    let firstSettled!: CustomEvent;
    act(() => {
      firstSettled = new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, {
        cancelable: true,
        detail: { messageId: 'msg-target' },
      });
      window.dispatchEvent(firstSettled);
    });
    expect(firstSettled.defaultPrevented).toBe(true);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);

    let secondPosition!: CustomEvent;
    let secondSettled!: CustomEvent;
    act(() => {
      vi.advanceTimersByTime(FLASH_TOTAL_MS + 100);
      secondPosition = new CustomEvent(MESSAGE_LOCATE_POSITION_EVENT, {
        cancelable: true,
        detail: { element: activeMsg, messageId: 'msg-target', scroller },
      });
      secondSettled = new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, {
        cancelable: true,
        detail: { messageId: 'msg-target' },
      });
      window.dispatchEvent(secondPosition);
      window.dispatchEvent(secondSettled);
    });

    expect(secondPosition.defaultPrevented).toBe(false);
    expect(secondSettled.defaultPrevented).toBe(false);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
  });
});
