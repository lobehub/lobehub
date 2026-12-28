import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONVERSATION_SCROLL_CLAIM_EVENT,
  MESSAGE_LOCATE_SETTLED_EVENT,
} from '@/features/Portal/TopicComments/messageLocator';
import * as findInDom from '@/utils/findInDom';

import { VLIST_CLASS_NAME } from '../ChatList/constants';
import { TOPIC_SEARCH_HIGHLIGHT } from './conversationHighlights';
import { useConversationHighlight } from './useConversationHighlight';

const FLASH_STEP_MS = 220;
const FLASH_SETTLE_FALLBACK_MS = 2500;
const FLASH_NO_LOCATE_FALLBACK_MS = 350;

const highlightsMap = new Map<string, { priority?: number; ranges: Range[] }>();

const getRangeTexts = (name: string) =>
  (highlightsMap.get(name)?.ranges ?? []).map((range) => range.toString());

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

describe('useConversationHighlight', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    highlightsMap.clear();
    document.body.innerHTML = '';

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
  });

  it('pulses the active keyword 3 times on locate settled and then restores steady active highlight', () => {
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

    // Unrelated message settle event is ignored.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-other' } }),
      );
    });
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    // Target settle event starts pulse 1 (on) and claims the scroller before scrolling.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(eventsOrder).toEqual(['claim', 'scroll']);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);

    // Step 1: pulse 1 off (active range hidden even from `all`).
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);

    // Step 2: pulse 2 on.
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    // Step 3: pulse 2 off.
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    // Step 4: pulse 3 on.
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    // Step 5: pulse 3 off.
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    // Step 6: settle back to idle (steady active + all).
    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书', '小红书']);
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

  it('re-scrolls and restarts the 3-pulse flash when locate settled arrives after fallback', () => {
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

    act(() => vi.advanceTimersByTime(FLASH_SETTLE_FALLBACK_MS));
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    act(() => vi.advanceTimersByTime(FLASH_STEP_MS));
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);

    // Locate settled arrives late and wins over the fallback run.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(2);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    act(() => vi.advanceTimersByTime(FLASH_STEP_MS * 6));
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

  it('starts the flash via fallback timer when the locate settled event never fires', () => {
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

    act(() => vi.advanceTimersByTime(FLASH_SETTLE_FALLBACK_MS));

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);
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

  it('skips blinking when prefers-reduced-motion is enabled while still scrolling into view', () => {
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
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual(['小红书']);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书', '小红书']);
  });

  it('keeps the active range hidden across MutationObserver repaints during the off phase', async () => {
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
      vi.advanceTimersByTime(FLASH_STEP_MS);
    });

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);

    const streamed = document.createElement('span');
    streamed.textContent = ' streaming';
    vlist.append(streamed);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(20);
    });

    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.active)).toEqual([]);
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.all)).toEqual(['小红书']);
  });

  it('clears timers, listeners, and highlights on unmount', () => {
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
    expect(getRangeTexts(TOPIC_SEARCH_HIGHLIGHT.flash)).toEqual(['小红书']);

    unmount();
    expect(highlightsMap.size).toBe(0);

    act(() => {
      vi.advanceTimersByTime(FLASH_STEP_MS * 10);
      window.dispatchEvent(
        new CustomEvent(MESSAGE_LOCATE_SETTLED_EVENT, { detail: { messageId: 'msg-target' } }),
      );
    });
    expect(highlightsMap.size).toBe(0);
    expect(findInDom.scrollRangeIntoView).toHaveBeenCalledTimes(1);
  });
});
