/**
 * @vitest-environment happy-dom
 */
import { act, fireEvent, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStore, Provider } from '../../store';
import { VLIST_CLASS_NAME } from '../constants';
import VirtualizedList from './VirtualizedList';

vi.mock('@/hooks/useDevDockMounted', () => ({
  useDevDockMounted: () => false,
}));

vi.mock('../../../WideScreenContainer', () => ({
  default: ({ children, style }: { children?: ReactNode; style?: React.CSSProperties }) => (
    <div style={style}>{children}</div>
  ),
}));

vi.mock('../../MessageForward', () => ({
  MessageForwardSelectToHere: () => null,
}));

vi.mock('../hooks/useConversationScroll', () => ({
  CONVERSATION_SPACER_TRANSITION_MS: 200,
  useConversationScroll: ({ dataSource }: { dataSource: string[] }) => ({
    isScrollShrinking: false,
    isSpacerMessage: () => false,
    listData: dataSource,
    onScrollOffset: vi.fn(),
    registerSpacerNode: vi.fn(),
    spacerActive: false,
    spacerHeight: 0,
  }),
}));

vi.mock('../hooks/useEarlierHistoryTrigger', () => ({
  useEarlierHistoryTrigger: () => ({
    onKeyDown: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchStart: vi.fn(),
    onUserScroll: vi.fn(),
    onWheel: vi.fn(),
  }),
}));

vi.mock('../hooks/useLaterHistoryTrigger', () => ({
  useLaterHistoryTrigger: () => ({
    onKeyDown: vi.fn(),
    onTouchMove: vi.fn(),
    onTouchStart: vi.fn(),
    onUserScroll: vi.fn(),
    onWheel: vi.fn(),
  }),
}));

vi.mock('../hooks/useReadingAnchor', () => ({
  useReadingAnchor: () => ({
    onScroll: vi.fn(),
  }),
}));

vi.mock('../hooks/useSelectionMessageIds', () => ({
  useSelectionMessageIds: () => new Set<string>(),
}));

vi.mock('../hooks/useTopicScrollPersist', () => ({
  useTopicScrollPersist: () => ({
    recordScroll: vi.fn(),
  }),
}));

vi.mock('./AutoScroll', () => ({
  default: () => null,
}));

vi.mock('./AutoScroll/useAutoScrollEnabled', () => ({
  useAutoScrollEnabled: () => false,
}));

vi.mock('./BackBottom', () => ({
  default: () => null,
}));

vi.mock('./HistoryPageError', () => ({
  default: () => null,
}));

vi.mock('./HistoryPageSkeleton', () => ({
  default: () => null,
}));

vi.mock('./PrintTranscript', () => ({
  default: () => null,
}));

const originalResizeObserver = globalThis.ResizeObserver;

const resize = new Map<Element, () => void>();

const installResizeObserver = () => {
  resize.clear();
  class MockResizeObserver {
    private callback: ResizeObserverCallback;

    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }

    disconnect() {}

    observe(target: Element) {
      resize.set(target, () => this.observe(target));
      const el = target as HTMLElement;
      this.callback(
        [
          {
            borderBoxSize: [],
            contentBoxSize: [],
            contentRect: {
              bottom: 600,
              height: el.classList.contains(VLIST_CLASS_NAME) ? 600 : 300,
              left: 0,
              right: 800,
              toJSON: () => ({}),
              top: 0,
              width: 800,
              x: 0,
              y: 0,
            },
            devicePixelContentBoxSize: [],
            target,
          },
        ] as unknown as ResizeObserverEntry[],
        this as unknown as ResizeObserver,
      );
    }

    unobserve() {}
  }

  globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
};

const renderList = () => {
  const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: 'topic-1' } });
  const result = render(
    <Provider createStore={() => store}>
      <VirtualizedList
        dataSource={['m1', 'm2', 'm3']}
        itemContent={(_, id) => <div data-testid={id}>{id}</div>}
      />
    </Provider>,
  );

  const scroller = result.container.querySelector(`.${VLIST_CLASS_NAME}`) as HTMLDivElement;
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
  Object.defineProperty(scroller, 'clientWidth', { configurable: true, value: 800 });
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1800 });

  const content = scroller.firstElementChild as HTMLDivElement;
  return { content, scroller, store, ...result };
};

const triggerScroll = (scroller: HTMLDivElement, scrollTop: number) => {
  act(() => {
    scroller.scrollTop = scrollTop;
    fireEvent.scroll(scroller);
  });
};

describe('VirtualizedList pointer-events guarding', () => {
  beforeEach(() => {
    installResizeObserver();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.ResizeObserver = originalResizeObserver;
  });

  it('offers BackBottom on expansion and resumes at the bottom on collapse without scroll events', () => {
    vi.useFakeTimers();
    const { content, scroller, store } = renderList();
    scroller.scrollTop = 1200;
    act(() => store.getState().setScrollState({ atBottom: true, autoScrollDetached: true }));

    const setHeight = (value: number) => {
      Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value });
      act(() => {
        resize.get(content)?.();
        vi.advanceTimersByTime(500);
      });
    };

    setHeight(2400);
    expect(store.getState().atBottom).toBe(false);
    expect(store.getState().autoScrollDetached).toBe(true);
    setHeight(1810);
    expect(store.getState().autoScrollDetached).toBe(true);
    setHeight(1800);
    expect(store.getState().atBottom).toBe(true);
    expect(store.getState().autoScrollDetached).toBe(false);
    expect(scroller.scrollTop).toBe(1200);
  });

  it('keeps pointer events enabled during programmatic scrolls', () => {
    // Regression: direct scrollTop writes during streaming auto-scroll bypassed
    // virtua's imperative scroll flag, so virtua applied pointer-events: none
    // for 150ms and flickered hover UI on every line wrap.
    const { content, scroller, store } = renderList();

    expect(store.getState().virtuaScrollMethods?.getScrollElement()).toBe(scroller);
    expect(store.getState().isScrolling).toBe(false);

    triggerScroll(scroller, 180);

    expect(store.getState().isScrolling).toBe(false);
    expect(content.style.pointerEvents).not.toBe('none');
  });

  it('preserves pointer-events: none during real user wheel scrolling and clears on scroll end', () => {
    vi.useFakeTimers();
    const { content, scroller, store } = renderList();

    act(() => {
      fireEvent.wheel(scroller, { deltaY: 120 });
    });
    triggerScroll(scroller, 300);

    expect(store.getState().isScrolling).toBe(true);
    expect(content.style.pointerEvents).toBe('none');

    act(() => {
      vi.advanceTimersByTime(200);
    });

    expect(store.getState().isScrolling).toBe(false);
    expect(content.style.pointerEvents).toBe('');
  });

  it('keeps pointer events enabled on programmatic scroll after user scrolling settles', () => {
    vi.useFakeTimers();
    const { content, scroller, store } = renderList();

    act(() => {
      fireEvent.wheel(scroller, { deltaY: 120 });
    });
    triggerScroll(scroller, 300);
    expect(content.style.pointerEvents).toBe('none');

    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(store.getState().isScrolling).toBe(false);
    expect(content.style.pointerEvents).toBe('');

    // Advance past USER_SCROLL_INTENT_TTL_MS (500ms) so the next scroll is programmatic.
    act(() => {
      vi.advanceTimersByTime(400);
    });

    triggerScroll(scroller, 420);

    expect(store.getState().isScrolling).toBe(false);
    expect(content.style.pointerEvents).not.toBe('none');
  });
});
