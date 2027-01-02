/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { type RefObject } from 'react';
import { type VListHandle } from 'virtua';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONVERSATION_SCROLL_CLAIM_EVENT,
  MESSAGE_LOCATE_POSITION_EVENT,
} from '@/features/Portal/TopicComments/messageLocator';

import { useTopicScrollPersist } from './useTopicScrollPersist';

const ROW_HEIGHT = 200;
const ROWS = Array.from({ length: 50 }, (_, index) => `m${index}`);

interface FakeScroller extends HTMLElement {
  emit: (type: string) => void;
  setScrollTop: ReturnType<typeof vi.fn<(value: number) => void>>;
}

const createHandle = (scrollSize = 6000, viewportSize = 800) => {
  const setScrollTop = vi.fn<(value: number) => void>();
  const listeners = new Map<string, Set<() => void>>();
  const handle = {
    findItemIndex: (offset: number) => Math.max(0, Math.floor(offset / ROW_HEIGHT)),
    getItemOffset: (index: number) => index * ROW_HEIGHT,
    scrollOffset: 0,
    scrollSize,
    scrollTo: vi.fn(),
    scrollToIndex: vi.fn(),
    viewportSize,
  };
  const scroller = {
    addEventListener: (type: string, listener: () => void) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    emit: (type: string) => {
      for (const listener of listeners.get(type) ?? []) listener();
    },
    removeEventListener: (type: string, listener: () => void) => {
      listeners.get(type)?.delete(listener);
    },
    get scrollHeight() {
      return handle.scrollSize;
    },
    get scrollTop() {
      return handle.scrollOffset;
    },
    set scrollTop(value: number) {
      setScrollTop(value);
    },
    setScrollTop,
  } as unknown as FakeScroller;

  return {
    handle,
    ref: { current: handle as unknown as VListHandle } as RefObject<VListHandle | null>,
    scroller,
  };
};

const advanceFrames = async (frames: number) => {
  await vi.advanceTimersByTimeAsync(frames * 32);
};

describe('useTopicScrollPersist deep-link handoff', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops deep-link settling once keyword scrolling claims the scroller', async () => {
    const { handle, ref, scroller } = createHandle();
    const container = document.createElement('div');
    const target = document.createElement('div');
    target.id = 'assistant-child';
    container.append(target);
    document.body.append(container);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalScrollerRect = scroller.getBoundingClientRect;
    const originalTargetRect = target.getBoundingClientRect;
    Element.prototype.scrollIntoView = vi.fn();
    scroller.getBoundingClientRect = () => DOMRect.fromRect({ height: 800, width: 800 });
    target.getBoundingClientRect = () =>
      DOMRect.fromRect({ height: 40, width: 400, y: 150 - scroller.scrollTop });

    try {
      renderHook(() =>
        useTopicScrollPersist({
          containerRef: { current: container },
          contextKey: 'main_agt_1_tpc_a',
          dataSource: ROWS,
          getScroller: () => scroller,
          messageDeepLink: {
            displayMessageId: 'assistant-group',
            id: 'assistant-child',
            index: 12,
            navigationKey: 'navigation-1',
          },
          virtuaRef: ref,
        }),
      );

      await advanceFrames(3);
      expect(scroller.setScrollTop).toHaveBeenCalled();
      scroller.setScrollTop.mockClear();

      scroller.emit(CONVERSATION_SCROLL_CLAIM_EVENT);
      handle.scrollOffset = 677;
      await advanceFrames(14);

      expect(scroller.setScrollTop).not.toHaveBeenCalled();
      expect(scroller.scrollTop).toBe(677);
    } finally {
      scroller.getBoundingClientRect = originalScrollerRect;
      target.getBoundingClientRect = originalTargetRect;
      container.remove();
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('skips scrollIntoView and settle when locate-position is prevented', async () => {
    const { ref, scroller } = createHandle();
    const container = document.createElement('div');
    const target = document.createElement('div');
    target.id = 'assistant-child';
    container.append(target);
    document.body.append(container);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const onHandled = vi.fn();
    const preventPosition = (event: Event) => {
      event.preventDefault();
    };
    window.addEventListener(MESSAGE_LOCATE_POSITION_EVENT, preventPosition);

    try {
      renderHook(() =>
        useTopicScrollPersist({
          containerRef: { current: container },
          contextKey: 'main_agt_1_tpc_a',
          dataSource: ROWS,
          getScroller: () => scroller,
          messageDeepLink: {
            displayMessageId: 'assistant-group',
            id: 'assistant-child',
            index: 12,
            navigationKey: 'navigation-1',
            onHandled,
          },
          virtuaRef: ref,
        }),
      );

      await advanceFrames(10);

      expect(scrollIntoView).not.toHaveBeenCalled();
      expect(scroller.setScrollTop).not.toHaveBeenCalled();
      expect(onHandled).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MESSAGE_LOCATE_POSITION_EVENT, preventPosition);
      container.remove();
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('keeps the existing scrollIntoView and settle path when locate-position is uncanceled', async () => {
    const { ref, scroller } = createHandle();
    const container = document.createElement('div');
    const target = document.createElement('div');
    target.id = 'assistant-child';
    container.append(target);
    document.body.append(container);
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    const originalScrollerRect = scroller.getBoundingClientRect;
    const originalTargetRect = target.getBoundingClientRect;
    Element.prototype.scrollIntoView = scrollIntoView;
    scroller.getBoundingClientRect = () => DOMRect.fromRect({ height: 800, width: 800 });
    target.getBoundingClientRect = () =>
      DOMRect.fromRect({ height: 40, width: 400, y: 150 - scroller.scrollTop });
    const onHandled = vi.fn();
    const positionSpy = vi.fn();
    window.addEventListener(MESSAGE_LOCATE_POSITION_EVENT, positionSpy);

    try {
      renderHook(() =>
        useTopicScrollPersist({
          containerRef: { current: container },
          contextKey: 'main_agt_1_tpc_a',
          dataSource: ROWS,
          getScroller: () => scroller,
          messageDeepLink: {
            displayMessageId: 'assistant-group',
            id: 'assistant-child',
            index: 12,
            navigationKey: 'navigation-1',
            onHandled,
          },
          virtuaRef: ref,
        }),
      );

      await advanceFrames(3);

      expect(positionSpy).toHaveBeenCalledTimes(1);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
      expect(scroller.setScrollTop).toHaveBeenCalled();
      expect(onHandled).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(MESSAGE_LOCATE_POSITION_EVENT, positionSpy);
      scroller.getBoundingClientRect = originalScrollerRect;
      target.getBoundingClientRect = originalTargetRect;
      container.remove();
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });
});
