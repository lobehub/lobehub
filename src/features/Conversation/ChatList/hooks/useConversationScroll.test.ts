/**
 * @vitest-environment happy-dom
 */
import type { UIChatMessage } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { createRef, type RefObject, useLayoutEffect } from 'react';
import { type VListHandle } from 'virtua';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as ConversationStoreModule from '../../store';
import { useConversationStore } from '../../store';
import {
  calculateConversationSpacerHeight,
  CONVERSATION_SPACER_ID,
  getConversationSpacerScrollEffect,
  useConversationScroll,
} from './useConversationScroll';

vi.mock('../../store', async (importOriginal) => {
  const actual = await importOriginal<typeof ConversationStoreModule>();
  return {
    ...actual,
    useConversationStore: vi.fn(),
  };
});

// ResizeObserver mock capturing the latest callback so tests can trigger it.
class MockResizeObserver {
  static latest: MockResizeObserver | null = null;
  callback: ResizeObserverCallback;
  observed: Element[] = [];
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    MockResizeObserver.latest = this;
  }
  observe(el: Element) {
    this.observed.push(el);
  }
  disconnect() {
    this.observed = [];
  }
  unobserve() {}
  trigger() {
    this.callback([], this as unknown as ResizeObserver);
  }
}

describe('useConversationScroll — helpers', () => {
  it('calculates remaining spacer height behind the latest assistant message', () => {
    expect(calculateConversationSpacerHeight(800, 200, 80)).toBe(520);
  });

  it('clamps spacer height to zero when content already fills the viewport', () => {
    expect(calculateConversationSpacerHeight(800, 300, 600)).toBe(0);
  });

  it('keeps the reserved spacer id stable', () => {
    expect(CONVERSATION_SPACER_ID).toBe('__conversation_spacer__');
  });

  it('cancels pin retries without shrinking the spacer while AI is streaming', () => {
    expect(
      getConversationSpacerScrollEffect({
        delta: -24,
        hasPrevOffset: true,
        hasUserIntent: true,
        isAIGenerating: true,
        isMounted: true,
      }),
    ).toEqual({ cancelPin: true, shrinkSpacer: false });
  });

  it('both cancels pin retries and shrinks the spacer after streaming stops', () => {
    expect(
      getConversationSpacerScrollEffect({
        delta: -24,
        hasPrevOffset: true,
        hasUserIntent: true,
        isAIGenerating: false,
        isMounted: true,
      }),
    ).toEqual({ cancelPin: true, shrinkSpacer: true });
  });

  it('does nothing when there is no previous offset to diff against', () => {
    expect(
      getConversationSpacerScrollEffect({
        delta: -999,
        hasPrevOffset: false,
        hasUserIntent: true,
        isAIGenerating: false,
        isMounted: true,
      }),
    ).toEqual({ cancelPin: false, shrinkSpacer: false });
  });

  it('ignores layout-driven negative offsets without user scroll intent', () => {
    expect(
      getConversationSpacerScrollEffect({
        delta: -24,
        hasPrevOffset: true,
        hasUserIntent: false,
        isAIGenerating: false,
        isMounted: true,
      }),
    ).toEqual({ cancelPin: false, shrinkSpacer: false });
  });
});

describe('useConversationScroll — pin behavior', () => {
  const scrollToIndex = vi.fn();
  const virtuaRef: RefObject<VListHandle | null> = createRef<VListHandle>();
  const assistantId = 'assistant-1';
  const userId = 'user-1';

  /**
   * State the mocked store will return. displayMessages is read by the hook
   * to verify "user + assistant pair was just appended".
   */
  type StoreFixture = {
    displayMessages: Array<
      Pick<UIChatMessage, 'id' | 'role'> &
        Partial<Pick<UIChatMessage, 'content' | 'extra' | 'metadata' | 'parentId'>>
    >;
    hasLaterMessages?: boolean;
    isAIGenerating: boolean;
    virtuaScrollMethods: {
      getItemOffset?: (i: number) => number;
      getItemSize?: (i: number) => number;
      getScrollElement?: () => HTMLElement | null;
      getScrollOffset?: () => number;
      getViewportSize?: () => number;
    } | null;
  };

  // Latest fixture is mutable so rerenders see up-to-date displayMessages.
  let currentFixture: StoreFixture = {
    displayMessages: [],
    isAIGenerating: false,
    virtuaScrollMethods: null,
  };

  const deriveDisplayMessages = (isSecondLastFromUser: boolean) =>
    isSecondLastFromUser
      ? [
          { id: userId, role: 'user' as const },
          { id: assistantId, role: 'assistant' as const },
        ]
      : [{ id: assistantId, role: 'assistant' as const }];

  const installStoreMock = () => {
    vi.mocked(useConversationStore).mockImplementation((selector: any) => {
      const probe: any = {
        displayMessages: currentFixture.displayMessages,
        hasLaterMessages: currentFixture.hasLaterMessages ?? false,
        operationState: { isAIGenerating: currentFixture.isAIGenerating },
        virtuaScrollMethods: currentFixture.virtuaScrollMethods,
      };
      return selector(probe);
    });
  };

  const renderScrollHook = (props: {
    contextKey?: string;
    dataSource: string[];
    headerOffset?: number;
    isSecondLastMessageFromUser: boolean;
    fixture?: Partial<StoreFixture>;
    onCommit?: (spacerActive: boolean) => void;
  }) => {
    currentFixture = {
      displayMessages: deriveDisplayMessages(props.isSecondLastMessageFromUser),
      isAIGenerating: false,
      virtuaScrollMethods: {
        getScrollOffset: () => 0,
        getViewportSize: () => 800,
      },
      ...props.fixture,
    };
    installStoreMock();

    const hook = renderHook(
      ({ contextKey, dataSource, isSecondLastMessageFromUser }) => {
        const scroll = useConversationScroll({
          contextKey,
          dataSource,
          headerOffset: props.headerOffset,
          isSecondLastMessageFromUser,
          virtuaRef,
        });
        useLayoutEffect(() => {
          props.onCommit?.(scroll.spacerActive);
        });
        return scroll;
      },
      {
        initialProps: {
          contextKey: props.contextKey,
          dataSource: props.dataSource,
          isSecondLastMessageFromUser: props.isSecondLastMessageFromUser,
        },
      },
    );

    const rerender = (next: {
      contextKey?: string;
      dataSource: string[];
      fixture?: Partial<StoreFixture>;
      hasLaterMessages?: boolean;
      isSecondLastMessageFromUser: boolean;
    }) => {
      const { fixture, hasLaterMessages, ...props } = next;
      currentFixture = {
        ...currentFixture,
        displayMessages: deriveDisplayMessages(next.isSecondLastMessageFromUser),
        hasLaterMessages: hasLaterMessages ?? currentFixture.hasLaterMessages,
        ...fixture,
      };
      hook.rerender({ contextKey: undefined, ...props });
    };

    return { ...hook, rerender };
  };

  const mountSpacer = async (register: (node: HTMLElement) => void) => {
    await act(async () => {
      register(document.createElement('div'));
      MockResizeObserver.latest?.trigger();
      await vi.advanceTimersByTimeAsync(32);
    });
  };

  beforeEach(() => {
    scrollToIndex.mockReset();
    // Attach a live mock handle; scrollToPinned reads virtuaRef.current at call time.
    virtuaRef.current = {
      getItemOffset: (i: number) => 2000 + i * 100,
      getItemSize: () => 100,
      scrollOffset: 0,
      scrollSize: 5000,
      scrollToIndex,
      viewportSize: 800,
    } as unknown as VListHandle;
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    MockResizeObserver.latest = null;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('scrolls to the user message when a user+assistant pair is appended', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: true });
  });

  it('does not start a new pin for a steer when a renderer shows the pair as separate rows', () => {
    const { rerender } = renderScrollHook({
      dataSource: [userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    rerender({
      dataSource: [userId, assistantId, 'steer', 'continuation'],
      fixture: {
        displayMessages: [
          ...deriveDisplayMessages(true),
          { id: 'steer', metadata: { steer: true }, role: 'user' },
          { id: 'continuation', role: 'assistant' },
        ],
      },
      isSecondLastMessageFromUser: true,
    });
    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('keeps bottom-follow off from the first send commit until the reply fills the viewport', async () => {
    let replyHeight = 80;
    const commits: boolean[] = [];
    const { rerender, result } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (i) => i * 100,
          getItemSize: () => replyHeight,
          getViewportSize: () => 800,
        },
      },
      isSecondLastMessageFromUser: false,
      onCommit: (active) => commits.push(active),
    });
    virtuaRef.current = {
      ...virtuaRef.current!,
      getItemOffset: (i) => i * 100,
      scrollOffset: 200,
      scrollSize: 1000,
    };
    commits.length = 0;
    const send = () =>
      rerender({
        dataSource: ['m0', 'm1', userId, assistantId],
        fixture: {
          displayMessages: [
            { id: userId, role: 'user' },
            { content: 'x'.repeat(replyHeight), id: assistantId, role: 'assistant' },
          ],
          isAIGenerating: true,
        },
        isSecondLastMessageFromUser: true,
      });
    send();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    // AutoScroll writes scrollTop in a layout effect, even on the very first commit.
    expect(commits).not.toContain(false);
    expect(result.current.spacerHeight).toBe(620);

    // Continued streaming must not keep postponing handoff to bottom-follow.
    for (let i = 0; i < 8; i++) {
      replyHeight = 710 + i * 20;
      send();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    }
    expect(result.current.spacerActive).toBe(false);
  });

  it('holds the original turn in view as the tray closes and a steer grows inside the same row', async () => {
    const list = document.createElement('div');
    const row = document.createElement('div');
    row.dataset.conversationRow = assistantId;
    list.append(row);
    let replyHeight = 142;
    let viewport = 496;
    const { result, rerender } = renderScrollHook({
      dataSource: ['history'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (index) => (index === 1 ? 1000 : 1080),
          getItemSize: () => replyHeight,
          getScrollElement: () => list,
          getViewportSize: () => viewport,
        },
      },
      isSecondLastMessageFromUser: false,
    });
    rerender({
      dataSource: ['history', userId, assistantId],
      fixture: { isAIGenerating: true },
      isSecondLastMessageFromUser: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.spacerHeight).toBe(274);
    const observer = MockResizeObserver.latest!;
    expect(observer.observed).toEqual(expect.arrayContaining([list, row]));

    // The initial send has already pinned the user. Only count subsequent scrolls.
    scrollToIndex.mockClear();
    // The viewport expands before the observer reports the new row height.
    viewport += 50;
    expect(result.current.pinnedOffset).toBe(1000);
    replyHeight += 68;
    await act(async () => {
      observer.trigger();
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(result.current.spacerHeight).toBe(256);
    expect(result.current.pinnedOffset).toBe(1000);
    expect(scrollToIndex).not.toHaveBeenCalled();

    // A multi-screen workflow consumes the spacer. Its collapse must not
    // expose earlier history while virtua measures the short answer.
    replyHeight = 2400;
    await act(async () => {
      observer.trigger();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.spacerHeight).toBe(0);
    expect(result.current.pinnedOffset).toBe(1000);
    const rowsBeforeFold = result.current.listData;
    replyHeight = 120;
    await act(async () => {
      observer.trigger();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.spacerHeight).toBe(346);
    expect(result.current.pinnedOffset).toBe(1000);
    expect(result.current.listData).toEqual(rowsBeforeFold);
  });

  it('does not restart a slide for each reply resize when the user target is unchanged', async () => {
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });
    let target = 1200;
    virtuaRef.current = {
      getItemOffset: () => target,
      scrollOffset: 800,
      scrollSize: 2000,
      scrollToIndex,
      viewportSize: 800,
    } as unknown as VListHandle;
    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    // The prompt is within one viewport. Wait for space instead of starting
    // a doomed slide against the estimated heights, then restarting it.
    expect(scrollToIndex).not.toHaveBeenCalled();
    await mountSpacer(result.current.registerSpacerNode);
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    scrollToIndex.mockClear();
    await act(async () => {
      MockResizeObserver.latest?.trigger();
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(scrollToIndex).not.toHaveBeenCalled();

    target = 1150;
    await act(async () => {
      MockResizeObserver.latest?.trigger();
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: true });
  });

  it('replaces offscreen height estimates as the sent rows come into view', async () => {
    let userHeight = 300;
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (i) => (i === 2 ? 2200 : 2200 + userHeight),
          getItemSize: () => 60,
          getViewportSize: () => 800,
        },
      },
      isSecondLastMessageFromUser: false,
    });
    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.spacerHeight).toBe(440);

    userHeight = 80;
    await mountSpacer(result.current.registerSpacerNode);
    expect(result.current.spacerHeight).toBe(660);
  });

  it('keeps an oversized prompt readable until the reader reaches the bottom', async () => {
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (i) => [0, 500, 1000, 1900][i],
          getItemSize: () => 80,
          getViewportSize: () => 800,
        },
      },
      isSecondLastMessageFromUser: false,
    });
    virtuaRef.current = {
      ...virtuaRef.current!,
      getItemOffset: () => 1000,
      getItemSize: () => 900,
      scrollOffset: 200,
      scrollSize: 1980,
    };
    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      fixture: { isAIGenerating: true },
      isSecondLastMessageFromUser: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: true });
    act(() => result.current.onScrollOffset(1000));
    expect(result.current.spacerActive).toBe(true);
    act(() => result.current.onScrollOffset(1180, true));
    expect(result.current.spacerActive).toBe(false);
  });

  it('discards pending measurements when another topic opens before the next frame', async () => {
    const { result, rerender } = renderScrollHook({
      contextKey: 'a',
      dataSource: ['m0', 'm1'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (i) => i * 100,
          getItemSize: () => 80,
          getViewportSize: () => 800,
        },
      },
      isSecondLastMessageFromUser: false,
    });
    rerender({
      contextKey: 'a',
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    rerender({ contextKey: 'b', dataSource: ['b0'], isSecondLastMessageFromUser: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.listData).toEqual(['b0']);
  });

  it('translates the pin target by headerOffset when a header slot row is present', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      headerOffset: 1,
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    // User message index 2 sits at virtua row 3 (header row 0 + messages).
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenCalledWith(3, { align: 'start', smooth: true });
  });

  it('does not scroll when a forward read appends its next page as a user+assistant pair', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      fixture: { hasLaterMessages: true },
      isSecondLastMessageFromUser: false,
    });

    // The last page lands: later rounds are no longer unread after it.
    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      hasLaterMessages: false,
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('does not scroll when an older round is prepended in front of the loaded rows', () => {
    const { rerender } = renderScrollHook({
      dataSource: [userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    rerender({
      dataSource: ['older-user', 'older-assistant', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('keeps a sent turn pinned when an earlier history page arrives', async () => {
    let offsets = [0, 100, 200, 350];
    let sizes = [100, 100, 150, 100];
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (index) => offsets[index],
          getItemSize: (index) => sizes[index],
          getViewportSize: () => 800,
        },
      },
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(result.current.spacerHeight).toBe(550);
    scrollToIndex.mockClear();

    offsets = [0, 50, 100, 200, 3000, 3150];
    sizes = [50, 50, 100, 2800, 150, 100];
    rerender({
      dataSource: ['older-user', 'older-assistant', 'm0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    expect(scrollToIndex).not.toHaveBeenCalled();

    await mountSpacer(result.current.registerSpacerNode);

    expect(scrollToIndex).toHaveBeenLastCalledWith(4, { align: 'start', smooth: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(32);
    });
    expect(result.current.spacerHeight).toBe(550);
  });

  it.each(['assistant', 'assistantGroup', 'agentCouncil', 'supervisor'] as const)(
    'remeasures a regenerated %s reply as it grows',
    async (role) => {
      let assistantHeight = 100;
      const replacementId = 'replacement-assistant';
      const userNode = document.createElement('div');
      userNode.dataset.messageId = userId;
      userNode.getBoundingClientRect = () => ({ height: 150 }) as DOMRect;
      const replacementNode = document.createElement('div');
      replacementNode.dataset.messageId = replacementId;
      replacementNode.getBoundingClientRect = () => ({ height: assistantHeight }) as DOMRect;
      document.body.append(userNode);

      try {
        const { result, rerender } = renderScrollHook({
          dataSource: ['m0', 'm1'],
          fixture: {
            virtuaScrollMethods: {
              getItemOffset: (index) => [0, 100, 200, 350][index],
              getItemSize: (index) => (index === 3 ? assistantHeight : 150),
              getViewportSize: () => 800,
            },
          },
          isSecondLastMessageFromUser: false,
        });
        rerender({
          dataSource: ['m0', 'm1', userId, assistantId],
          isSecondLastMessageFromUser: true,
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        expect(result.current.spacerHeight).toBe(550);

        // Regeneration leaves the user alone before its new branch is rendered.
        rerender({
          dataSource: ['m0', 'm1', userId],
          fixture: {
            displayMessages: [{ id: userId, role: 'user' }],
            isAIGenerating: true,
          },
          isSecondLastMessageFromUser: false,
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        expect(result.current.spacerHeight).toBe(650);

        document.body.append(replacementNode);
        rerender({
          dataSource: ['m0', 'm1', userId, replacementId],
          fixture: {
            displayMessages: [
              { id: userId, role: 'user' },
              role === 'agentCouncil'
                ? {
                    // FlatListBuilder attaches parentMessageId on agentCouncil virtual messages at runtime.
                    extra: { parentMessageId: userId } as unknown as UIChatMessage['extra'],
                    id: replacementId,
                    role,
                  }
                : { id: replacementId, parentId: userId, role },
            ],
          },
          isSecondLastMessageFromUser: true,
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        expect(result.current.spacerHeight).toBe(550);

        assistantHeight = 700;
        act(() => {
          const observer = MockResizeObserver.latest;
          if (observer?.observed.includes(replacementNode)) observer.trigger();
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(32);
        });
        expect(result.current.spacerHeight).toBe(0);
      } finally {
        userNode.remove();
        replacementNode.remove();
      }
    },
  );

  it('does not scroll when only the assistant message is appended', () => {
    const { rerender } = renderScrollHook({
      dataSource: [userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    scrollToIndex.mockClear();

    rerender({
      dataSource: [userId, assistantId, 'followup'],
      isSecondLastMessageFromUser: false,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('does not scroll when the dataSource length is unchanged', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['a', 'b', 'c', 'd'],
      isSecondLastMessageFromUser: true,
    });
    scrollToIndex.mockClear();

    rerender({
      dataSource: ['a', 'b', 'c', 'd'],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('does not scroll when the dataSource shrinks (deletion)', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['a', 'b', 'c', 'd', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    scrollToIndex.mockClear();

    rerender({
      dataSource: ['a', 'b', 'c', 'd'],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('does not treat a topic switch as a send even when the length delta is +2', () => {
    const { rerender } = renderScrollHook({
      contextKey: 'main_agt_1_tpc_a',
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      contextKey: 'main_agt_1_tpc_b',
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('deactivates a live spacer when the context switches', async () => {
    const { result, rerender } = renderScrollHook({
      contextKey: 'main_agt_1_tpc_a',
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
      fixture: {
        virtuaScrollMethods: {
          getItemOffset: (i: number) => i * 100,
          getItemSize: () => 80,
          getScrollOffset: () => 0,
          getViewportSize: () => 800,
        },
      },
    });

    rerender({
      contextKey: 'main_agt_1_tpc_a',
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(result.current.spacerActive).toBe(true);

    rerender({
      contextKey: 'main_agt_1_tpc_b',
      dataSource: ['x0', 'x1', 'x2'],
      isSecondLastMessageFromUser: false,
    });

    expect(result.current.spacerActive).toBe(false);
    expect(result.current.listData).toEqual(['x0', 'x1', 'x2']);
  });

  it('does not throw or scroll when virtuaRef is not ready at send time', () => {
    virtuaRef.current = null;

    const { rerender } = renderScrollHook({
      dataSource: [assistantId],
      isSecondLastMessageFromUser: false,
    });

    expect(() =>
      rerender({
        dataSource: ['m0', userId, assistantId],
        isSecondLastMessageFromUser: true,
      }),
    ).not.toThrow();

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('stops pinning once the user scrolls up', () => {
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    scrollToIndex.mockClear();

    // User scrolls up: offset decreased (hook tracks prev via getScrollOffset=0)
    act(() => {
      // simulate viewport mount via prev offset seeding: first call seeds prev=0
      result.current.onScrollOffset(0);
      // then user scrolls up (negative delta)
      result.current.onScrollOffset(-50, true);
    });

    // Simulate a later layout bump that would have re-fired a scroll before.
    // Since pin was cleared, no scroll should be called.
    // Re-render with same dataSource triggers the pin-re-fire effect path only
    // when pinRef is set; it's null now.
    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  // Regression: the send scroll fires before the spacer row exists and gets
  // clamped by virtua, so the visible slide is the settle re-pin after mount.
  // An instant re-pin there aborts the animation (the "no slide" bug).
  it('keeps settle re-pins smooth right after send', async () => {
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: true });
    scrollToIndex.mockClear();

    vi.advanceTimersByTime(100);
    await mountSpacer(result.current.registerSpacerNode);

    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: true });
  });

  // Regression: settle re-pins fire while the content height is still changing
  // (e.g. a workflow collapse at turn completion). A smooth scroll there is
  // itself a visible slide, so late re-pins must land instantly.
  it('re-pins without smooth scrolling once the send animation window has passed', async () => {
    const { result, rerender } = renderScrollHook({
      dataSource: ['m0', 'm1'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['m0', 'm1', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    scrollToIndex.mockClear();

    vi.advanceTimersByTime(1000);
    await mountSpacer(result.current.registerSpacerNode);

    expect(scrollToIndex).toHaveBeenCalledWith(2, { align: 'start', smooth: false });
  });

  it('does not scroll on initial render', () => {
    renderScrollHook({
      dataSource: ['a', 'b', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('targets the correct index when multiple turns accumulate', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['a', 'b', 'c', 'd'],
      isSecondLastMessageFromUser: false,
    });

    rerender({
      dataSource: ['a', 'b', 'c', 'd', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).toHaveBeenLastCalledWith(4, { align: 'start', smooth: true });
  });

  it('updates the pin index for the latest turn when a second pair is appended', () => {
    const { rerender } = renderScrollHook({
      dataSource: ['a', 'b'],
      isSecondLastMessageFromUser: false,
    });

    // first send
    rerender({
      dataSource: ['a', 'b', userId, assistantId],
      isSecondLastMessageFromUser: true,
    });
    expect(scrollToIndex).toHaveBeenLastCalledWith(2, { align: 'start', smooth: true });

    // second send — fixture keeps displayMessages ending in user+assistant
    rerender({
      dataSource: ['a', 'b', userId, assistantId, 'u2', 'a2'],
      isSecondLastMessageFromUser: true,
    });

    expect(scrollToIndex).toHaveBeenLastCalledWith(4, { align: 'start', smooth: true });
  });

  // Regression: the messages ResizeObserver must rebind to the freshly sent
  // user + assistant DOM nodes. The earlier memo had `[dataSource,
  // displayMessages]` deps but read an ref that is updated later inside the
  // send-detection effect — so the signature could remain stale on the next
  // render and the observer would never hook the new turn.
  it('observes the freshly sent user + assistant DOM nodes after a send', async () => {
    // Render user/assistant nodes with data-message-id so the hook's
    // document.querySelector('[data-message-id="..."]') can find them.
    const userEl = document.createElement('div');
    userEl.setAttribute('data-message-id', userId);
    const assistantEl = document.createElement('div');
    assistantEl.setAttribute('data-message-id', assistantId);
    document.body.append(userEl, assistantEl);

    try {
      const { rerender } = renderScrollHook({
        dataSource: ['m0', 'm1'],
        isSecondLastMessageFromUser: false,
      });

      // Grab the observer that was created before the send. It may already
      // exist (empty deps) or not; either way we reset the "latest" slot so
      // the post-send observer is the one we inspect.
      MockResizeObserver.latest = null;

      rerender({
        dataSource: ['m0', 'm1', userId, assistantId],
        isSecondLastMessageFromUser: true,
      });

      // Flush any pending microtasks + rAFs the send effect scheduled.
      await act(async () => {
        vi.runAllTimers();
        await Promise.resolve();
      });

      const observer = MockResizeObserver.latest as MockResizeObserver | null;
      expect(observer, 'no ResizeObserver was created for messages').not.toBeNull();
      const observedIds = observer!.observed.map((el: Element) =>
        (el as HTMLElement).getAttribute('data-message-id'),
      );
      expect(observedIds).toContain(userId);
      expect(observedIds).toContain(assistantId);
    } finally {
      userEl.remove();
      assistantEl.remove();
    }
  });
});
