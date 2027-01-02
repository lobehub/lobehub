import { type AssistantContentBlock, type UIChatMessage } from '@lobechat/types';
import debug from 'debug';
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type VListHandle } from 'virtua';

import { dataSelectors, messageStateSelectors, useConversationStore } from '../../store';
import { AUTO_SCROLL_REATTACH_THRESHOLD } from '../utils/autoScrollFollow';

const log = debug('lobe:conversation:scroll');

export const CONVERSATION_SPACER_ID = '__conversation_spacer__';
export const CONVERSATION_SPACER_TRANSITION_MS = 200;

const SCROLL_SHRINK_END_DELAY_MS = 150;

// Keep the initial slide smooth through measurement. Later layout corrections
// (e.g. a workflow collapsing at turn completion) should be imperceptible.
const SEND_SCROLL_ANIMATION_WINDOW_MS = 800;

// -------- pure helpers --------

export const calculateConversationSpacerHeight = (
  viewportHeight: number,
  userHeight: number,
  assistantHeight: number,
) => Math.max(Math.round(viewportHeight - userHeight - assistantHeight), 0);

interface ConversationSpacerScrollEffectOptions {
  delta: number;
  hasPrevOffset: boolean;
  hasUserIntent: boolean;
  isAIGenerating: boolean;
  isMounted: boolean;
}

export const getConversationSpacerScrollEffect = ({
  delta,
  hasPrevOffset,
  hasUserIntent,
  isAIGenerating,
  isMounted,
}: ConversationSpacerScrollEffectOptions) => {
  const cancelPin = isMounted && hasPrevOffset && hasUserIntent && delta < 0;

  return {
    cancelPin,
    shrinkSpacer: cancelPin && !isAIGenerating,
  };
};

const getMessageElement = (messageId: string | null) => {
  if (!messageId) return null;

  return document.querySelector(`[data-message-id="${messageId}"]`) as HTMLElement | null;
};

const getMessageHeight = (messageId: string | null) => {
  return getMessageElement(messageId)?.getBoundingClientRect().height || 0;
};

const getRenderableTailSignature = (message: UIChatMessage | undefined) => {
  if (!message) return '';

  const tailBlock: AssistantContentBlock | UIChatMessage =
    message.children && message.children.length > 0 ? message.children.at(-1)! : message;

  const contentLength = tailBlock.content?.length || 0;
  const reasoningLength = tailBlock.reasoning?.content?.length || 0;
  const toolCount = tailBlock.tools?.length || 0;

  return `${contentLength}:${reasoningLength}:${toolCount}:${message.updatedAt || 0}`;
};

// ---------------------------------------------------------------------------
// Sub-hook: spacer layout signal
// ---------------------------------------------------------------------------
//
// Watches the spacer DOM node with a scoped ResizeObserver. Every size change
// bumps `spacerLayoutVersion`, which the pin controller uses as "layout
// settled" beats to retry its scroll.
//
// A scoped observer (rather than a document-wide selector) is deliberate:
// ConversationProvider can mount several chat lists simultaneously, and a
// global selector would attach to another panel's spacer.
// ---------------------------------------------------------------------------
const useSpacerLayoutSignal = (measure: () => void) => {
  const [spacerLayoutVersion, setSpacerLayoutVersion] = useState(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const frameRef = useRef<number | null>(null);

  const cleanup = useCallback(() => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    if (frameRef.current !== null) cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  }, []);

  const registerSpacerNode = useCallback(
    (node: HTMLElement | null) => {
      cleanup();

      if (!node || typeof ResizeObserver === 'undefined') return;

      // A send from history scrolls previously unmounted rows into view.
      // Replace their estimated sizes before settling the pin.
      measure();
      const observer = new ResizeObserver(() => {
        // Wait for virtua to incorporate the measured size into its scroll range.
        if (frameRef.current !== null) return;
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null;
          setSpacerLayoutVersion((v) => v + 1);
        });
      });
      observer.observe(node);
      observerRef.current = observer;
    },
    [cleanup, measure],
  );

  useEffect(() => cleanup, [cleanup]);

  return { registerSpacerNode, spacerLayoutVersion };
};

// ---------------------------------------------------------------------------
// Sub-hook: spacer height & mount lifecycle
// ---------------------------------------------------------------------------
//
// Owns the spacer's natural height, its mount/unmount timing, and the user-
// driven shrink reduction. Measures via virtua's item methods when available,
// falling back to DOM `getBoundingClientRect` otherwise.
//
// Also hosts the ResizeObserver for the tracked user/assistant messages so
// that spacer height stays in sync as those messages grow.
// ---------------------------------------------------------------------------
interface UseSpacerHeightArgs {
  assistantMessageIndex: number | null;
  dataSource: string[];
  getItemOffset: ((index: number) => number) | undefined;
  getItemSize: ((index: number) => number) | undefined;
  getScrollElement: (() => HTMLElement | null) | undefined;
  getViewportSize: (() => number) | undefined;
  isAIGenerating: boolean;
  latestAssistantSignature: string;
  userMessageIndex: number | null;
}

const useSpacerHeight = ({
  dataSource,
  getItemOffset,
  getItemSize,
  getScrollElement,
  getViewportSize,
  isAIGenerating,
  latestAssistantSignature,
  userMessageIndex,
  assistantMessageIndex,
}: UseSpacerHeightArgs) => {
  const [userOffset, setUserOffset] = useState(0);
  const [naturalHeight, setNaturalHeight] = useState<number | null>(null);
  const [scrollReduction, setScrollReduction] = useState(0);
  const [mounted, setMounted] = useState(false);

  const mountedRef = useRef(false);
  mountedRef.current = mounted;

  const renderedHeight = Math.max((naturalHeight ?? 0) - scrollReduction, 0);
  const isScrollShrinking = scrollReduction > 0;

  const userId = userMessageIndex === null ? null : dataSource[userMessageIndex];
  const assistantId = assistantMessageIndex === null ? null : dataSource[assistantMessageIndex];

  // A new chunk can arrive faster than the collapse transition. Start the
  // countdown once on reaching zero, not once per measurement.
  useEffect(() => {
    if (!mounted || naturalHeight !== 0 || isAIGenerating) return;

    const timer = setTimeout(() => setMounted(false), CONVERSATION_SPACER_TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [isAIGenerating, mounted, naturalHeight, userId]);

  const updateSpacerHeight = useCallback(() => {
    const userIndex = userMessageIndex;
    const assistantIndex = assistantMessageIndex;
    const viewportHeight = getViewportSize?.() || window.innerHeight;

    let nextHeight: number;

    if (userIndex !== null && assistantIndex !== null && getItemOffset && getItemSize) {
      const userTop = getItemOffset(userIndex);
      setUserOffset(userTop);
      const assistantBottom = getItemOffset(assistantIndex) + getItemSize(assistantIndex);

      nextHeight = Math.max(Math.round(viewportHeight - (assistantBottom - userTop)), 0);
    } else {
      const userHeight = getMessageHeight(userId);
      if (!userHeight) return;

      const assistantHeight = getMessageHeight(assistantId);

      nextHeight = calculateConversationSpacerHeight(viewportHeight, userHeight, assistantHeight);
    }

    setNaturalHeight(nextHeight);
    if (nextHeight > 0) setMounted(true);
  }, [
    assistantId,
    assistantMessageIndex,
    getItemOffset,
    getItemSize,
    getViewportSize,
    userId,
    userMessageIndex,
  ]);

  // Coalesce streaming commits and row resizes. The frame belongs to this
  // turn only: a queued measurement must never remount another topic's spacer.
  const frame = useRef<number | null>(null);
  const measuredUser = useRef<string | null>(null);
  const measure = useCallback(() => {
    if (!userId || frame.current !== null) return;
    const read = () => {
      frame.current = null;
      measuredUser.current = userId;
      updateSpacerHeight();
    };
    // A frame scheduled in the send commit may run before virtua's first
    // ResizeObserver delivery. Keep the previous spacer until the new rows
    // are measured, or the browser can clamp a second send back up the page.
    frame.current = requestAnimationFrame(() => {
      if (measuredUser.current === userId) read();
      else frame.current = requestAnimationFrame(read);
    });
  }, [updateSpacerHeight, userId]);

  useLayoutEffect(() => {
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [measure]);

  useEffect(() => {
    measure();
    if (!userId || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(measure);
    const userEl = getMessageElement(userId);
    // Pending bubbles are siblings of the assistant until the run restarts.
    // Measure the whole row and the viewport (the composer tray can shrink).
    const scroller = getScrollElement?.();
    const assistantEl =
      scroller?.querySelector(`[data-conversation-row="${assistantId}"]`) ??
      getMessageElement(assistantId);
    if (scroller) observer.observe(scroller);
    if (userEl) observer.observe(userEl);
    if (assistantEl) observer.observe(assistantEl);

    return () => observer.disconnect();
  }, [assistantId, getScrollElement, latestAssistantSignature, measure, userId]);

  return {
    isScrollShrinking,
    mounted,
    mountedRef,
    renderedHeight,
    userOffset,
    naturalHeight,
    setMounted,
    setNaturalHeight,
    setScrollReduction,
    measure,
  };
};

// ---------------------------------------------------------------------------
// Sub-hook: pin controller
// ---------------------------------------------------------------------------
//
// Owns the pin state machine. Pin is "we just sent a message and want the
// viewport anchored to the user turn until the spacer stops resizing or the
// user scrolls away."
//
// `scrollToPinned` reads `virtuaRef.current?.scrollToIndex` at call time, not
// during render — this avoids the race where a send effect ran before the
// ref was attached and silently dropped the scroll.
// ---------------------------------------------------------------------------
type PinState = { lastTarget?: number; messageId: string; sentAt: number } | null;

const usePinController = ({
  dataSource,
  headerOffset,
  virtuaRef,
}: {
  dataSource: string[];
  headerOffset: number;
  virtuaRef: RefObject<VListHandle | null>;
}) => {
  const pinRef = useRef<PinState>(null);
  const dataSourceRef = useRef(dataSource);
  dataSourceRef.current = dataSource;

  const scrollToPinned = useCallback(
    (reason: 'send' | 'spacer layout settle' | 'full turn') => {
      const pin = pinRef.current;
      if (!pin) return;
      const index = dataSourceRef.current.indexOf(pin.messageId);
      if (index < 0) return;

      const list = virtuaRef.current;
      if (!list) {
        log('scrollToPinned skipped: virtua not ready (%s) index=%d', reason, index);
        return;
      }

      const smooth = Date.now() - pin.sentAt < SEND_SCROLL_ANIMATION_WINDOW_MS;

      const row = index + headerOffset;
      // A growing reply shrinks the spacer, but normally leaves the top of
      // the turn exactly where it was. Don't restart a native smooth scroll
      // or arm virtua's resize-following instant scroll on every such resize.
      const target = list.getItemOffset(row);
      const reachable = Math.min(target, list.scrollSize - list.viewportSize);
      if (Math.abs(list.scrollOffset - target) < 1 || (smooth && pin.lastTarget === reachable))
        return;
      if (reason !== 'send') pin.lastTarget = reachable;

      log('scrollToPinned (%s) index=%d smooth=%s', reason, index, smooth);
      // Resolve the message index again after paging; the header shifts virtua rows.
      list.scrollToIndex(row, { align: 'start', smooth });
    },
    [headerOffset, virtuaRef],
  );

  const clearPin = useCallback((reason: string) => {
    if (!pinRef.current) return;
    log('clearPin (%s) message=%s', reason, pinRef.current.messageId);
    pinRef.current = null;
  }, []);

  return { clearPin, pinRef, scrollToPinned };
};

// ---------------------------------------------------------------------------
// Sub-hook: scroll cancel + shrink
// ---------------------------------------------------------------------------
//
// Converts raw scrollOffset deltas into pin cancellation and spacer-shrink
// actions. Streaming vs. idle behavior is identical about canceling the pin;
// shrinking only happens after streaming has ended so the spacer doesn't
// fight the assistant's growth animation.
// ---------------------------------------------------------------------------
interface UseScrollShrinkArgs {
  clearPin: (reason: string) => void;
  getScrollOffset: (() => number) | undefined;
  isAIGenerating: boolean;
  isAIGeneratingRef: RefObject<boolean>;
  mountedRef: RefObject<boolean>;
  setScrollReduction: (updater: (prev: number) => number) => void;
}

const useScrollShrink = ({
  clearPin,
  getScrollOffset,
  isAIGenerating,
  isAIGeneratingRef,
  mountedRef,
  setScrollReduction,
}: UseScrollShrinkArgs) => {
  const prevScrollOffsetRef = useRef<number | null>(null);
  const scrollShrinkEndTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onScrollOffset = useCallback(
    (currentScrollOffset: number, hasUserIntent = false) => {
      const prevOffset = prevScrollOffsetRef.current;
      prevScrollOffsetRef.current = currentScrollOffset;

      const delta = prevOffset === null ? 0 : currentScrollOffset - prevOffset;
      const { cancelPin, shrinkSpacer } = getConversationSpacerScrollEffect({
        delta,
        hasPrevOffset: prevOffset !== null,
        hasUserIntent,
        isAIGenerating: isAIGeneratingRef.current,
        isMounted: mountedRef.current,
      });

      if (!cancelPin) return;

      clearPin('user scrolled up');

      if (!shrinkSpacer) return;

      setScrollReduction((prev) => prev + Math.abs(delta));

      if (scrollShrinkEndTimerRef.current) clearTimeout(scrollShrinkEndTimerRef.current);
      scrollShrinkEndTimerRef.current = setTimeout(() => {
        scrollShrinkEndTimerRef.current = null;
      }, SCROLL_SHRINK_END_DELAY_MS);
    },
    [clearPin, isAIGeneratingRef, mountedRef, setScrollReduction],
  );

  // Seed prev offset on generation flip — avoids stale deltas across streaming boundaries.
  useEffect(() => {
    prevScrollOffsetRef.current = getScrollOffset?.() ?? null;
  }, [getScrollOffset, isAIGenerating]);

  useEffect(() => {
    return () => {
      if (scrollShrinkEndTimerRef.current) clearTimeout(scrollShrinkEndTimerRef.current);
    };
  }, []);

  return { onScrollOffset, prevScrollOffsetRef };
};

// ---------------------------------------------------------------------------
// Main hook
// ---------------------------------------------------------------------------
//
// Design notes:
//
// - A single `prevLengthRef` and a single send decision replace the
//   two legacy hooks (`useConversationSpacer` + `useScrollToUserMessage`)
//   that each tracked length independently and could disagree across
//   renders, causing the "send but no scroll" regressions.
// - `virtuaRef` is passed through, not `scrollToIndex`, so the pin reads the
//   ref at call time — closing the race where the ref hadn't been attached.
// - Spacer resizes retry a clamped or displaced target.
// ---------------------------------------------------------------------------
export interface UseConversationScrollOptions {
  cancelRestore?: () => void;
  /**
   * Conversation identity. The hook instance survives in-place topic switches
   * (the provider is not keyed by context), so a change here means the whole
   * dataSource was swapped for another conversation: send-detection and any
   * live spacer/pin state must reset instead of reading the new list through
   * the old topic's indices.
   */
  contextKey?: string;
  dataSource: string[];
  /**
   * Number of synthetic rows prepended to the VList before the messages
   * (e.g. the headerSlot spacer). The pin targets message indices, so virtua
   * calls translate by this offset.
   */
  headerOffset?: number;
  isSecondLastMessageFromUser: boolean;
  virtuaRef: RefObject<VListHandle | null>;
}

export interface UseConversationScrollResult {
  /**
   * True while the user is actively dragging the spacer shorter via scroll-up.
   * Consumers can use this to disable the spacer's height transition so it
   * follows the pointer 1:1 instead of animating.
   */
  isScrollShrinking: boolean;
  isSpacerMessage: (id: string) => boolean;
  listData: string[];
  onScrollOffset: (scrollOffset: number, hasUserIntent?: boolean) => void;
  /** Keep the pinned row reachable between composer resize and virtua measurement. */
  pinnedOffset: number;
  registerSpacerNode: (node: HTMLElement | null) => void;
  spacerActive: boolean;
  spacerHeight: number;
}

export const useConversationScroll = ({
  cancelRestore,
  contextKey,
  dataSource,
  headerOffset = 0,
  isSecondLastMessageFromUser,
  virtuaRef,
}: UseConversationScrollOptions): UseConversationScrollResult => {
  const displayMessages = useConversationStore(dataSelectors.displayMessages);
  const hasLaterMessages = useConversationStore(dataSelectors.hasLaterMessages);
  const isAIGenerating = useConversationStore(messageStateSelectors.isAIGenerating);
  const getItemOffset = useConversationStore((s) => s.virtuaScrollMethods?.getItemOffset);
  const getItemSize = useConversationStore((s) => s.virtuaScrollMethods?.getItemSize);
  const getScrollElement = useConversationStore((s) => s.virtuaScrollMethods?.getScrollElement);
  const getScrollOffset = useConversationStore((s) => s.virtuaScrollMethods?.getScrollOffset);
  const getViewportSize = useConversationStore((s) => s.virtuaScrollMethods?.getViewportSize);

  const isAIGeneratingRef = useRef(isAIGenerating);
  isAIGeneratingRef.current = isAIGenerating;

  // Pin the user by ID so paging cannot move the turn. Its visible response
  // is the next row and can be replaced by regeneration; do not retain the
  // old response ID or cross into the next user turn while a reply is absent.
  const [userMessageId, setUserMessageId] = useState<string | null>(null);
  const userIndex = userMessageId === null ? -1 : dataSource.indexOf(userMessageId);
  const nextMessageId = userIndex < 0 ? undefined : dataSource[userIndex + 1];
  const nextMessage = nextMessageId
    ? displayMessages.find((message) => message.id === nextMessageId)
    : undefined;
  const userMessageIndex = userIndex < 0 ? null : userIndex;
  const assistantMessageIndex = nextMessage && nextMessage.role !== 'user' ? userIndex + 1 : null;
  const lastId = dataSource.at(-1);
  const prevLengthRef = useRef(dataSource.length);
  const prevLastIdRef = useRef<string | undefined>(lastId);
  // Whether later rounds were still unread as of the previous dataSource. A
  // send can only append at the end of the conversation, so a pair appended
  // while later rounds were unread is a forward read's next page.
  const hadLaterMessagesRef = useRef(hasLaterMessages);

  const latestAssistantSignature = useMemo(() => {
    const assistantId =
      assistantMessageIndex !== null && assistantMessageIndex >= 0
        ? dataSource[assistantMessageIndex]
        : null;
    if (!assistantId) return '';
    const assistantMessage = displayMessages.find((message) => message.id === assistantId);
    // A steer extends this row without changing the original assistant.
    const tail = displayMessages.at(-1);
    return tail && tail !== assistantMessage
      ? `${getRenderableTailSignature(assistantMessage)}:${tail.id}:${getRenderableTailSignature(tail)}`
      : getRenderableTailSignature(assistantMessage);
  }, [assistantMessageIndex, dataSource, displayMessages]);

  const {
    isScrollShrinking,
    mounted,
    mountedRef,
    renderedHeight,
    userOffset,
    naturalHeight,
    setMounted,
    setNaturalHeight,
    setScrollReduction,
    measure,
  } = useSpacerHeight({
    assistantMessageIndex,
    dataSource,
    getItemOffset,
    getItemSize,
    getScrollElement,
    getViewportSize,
    isAIGenerating,
    latestAssistantSignature,
    userMessageIndex,
  });

  const { registerSpacerNode, spacerLayoutVersion } = useSpacerLayoutSignal(measure);

  const { clearPin, pinRef, scrollToPinned } = usePinController({
    dataSource,
    headerOffset,
    virtuaRef,
  });

  const { onScrollOffset: handleShrink, prevScrollOffsetRef } = useScrollShrink({
    clearPin,
    getScrollOffset,
    isAIGenerating,
    isAIGeneratingRef,
    mountedRef,
    setScrollReduction,
  });

  // AutoScroll runs in a child layout effect. Claim the send in the render
  // that inserts the pair, before it can jump to virtua's estimated bottom.
  // Compare only against the last committed list, excluding history paging.
  const prevContextKeyRef = useRef(contextKey);
  const isSend =
    prevContextKeyRef.current === contextKey &&
    !hadLaterMessagesRef.current &&
    dataSource.length === prevLengthRef.current + 2 &&
    dataSource.at(-3) === prevLastIdRef.current &&
    isSecondLastMessageFromUser &&
    displayMessages.at(-2)?.role === 'user' &&
    !displayMessages.at(-2)?.metadata?.steer;
  const spacerActive = isSend || mounted;

  useLayoutEffect(() => {
    const switched = prevContextKeyRef.current !== contextKey;
    prevContextKeyRef.current = contextKey;
    prevLengthRef.current = dataSource.length;
    prevLastIdRef.current = lastId;
    hadLaterMessagesRef.current = hasLaterMessages;

    if (switched || (!isSend && userMessageId !== null && userIndex < 0)) {
      clearPin(switched ? 'context switch' : 'turn removed');
      setUserMessageId(null);
      setMounted(false);
      setScrollReduction(() => 0);
      prevScrollOffsetRef.current = null;
      return;
    }
    if (!isSend) return;

    const messageId = dataSource.at(-2);
    if (!messageId) return;
    cancelRestore?.();
    setScrollReduction(() => 0);
    prevScrollOffsetRef.current = getScrollOffset?.() ?? null;
    setUserMessageId(messageId);
    if (!mounted || naturalHeight === 0) setNaturalHeight(null);
    setMounted(true);
    pinRef.current = { messageId, sentAt: Date.now() };
    // Adjacent rows are already in virtua's render range. Wait for their
    // actual heights and the spacer before starting one continuous slide.
    // Offscreen sends need an immediate scroll to mount the target rows.
    const list = virtuaRef.current;
    const row = dataSource.length - 2 + headerOffset;
    const offscreen =
      list &&
      list.viewportSize > 0 &&
      list.getItemOffset(row) - list.scrollOffset > list.viewportSize + 1;
    if (offscreen) scrollToPinned('send');
  });

  useEffect(() => {
    if (!spacerActive) clearPin('spacer unmounted');
  }, [clearPin, spacerActive]);

  useEffect(() => {
    if (spacerLayoutVersion) scrollToPinned('spacer layout settle');
  }, [scrollToPinned, spacerLayoutVersion]);

  // A turn that already fills the viewport has no spacer to observe.
  useEffect(() => {
    if (mounted && naturalHeight === 0 && !isSend) scrollToPinned('full turn');
  }, [isSend, mounted, naturalHeight, scrollToPinned]);

  // Collapse spacer to unmount once the user has shrunk it to zero.
  useEffect(() => {
    if (renderedHeight === 0 && mounted && isScrollShrinking) {
      setMounted(false);
      setScrollReduction(() => 0);
      prevScrollOffsetRef.current = null;
    }
  }, [
    isScrollShrinking,
    mounted,
    prevScrollOffsetRef,
    renderedHeight,
    setMounted,
    setScrollReduction,
  ]);

  useEffect(() => {
    if (mounted) measure();
  }, [isAIGenerating, mounted, measure]);

  // Fill the last few pixels with the stream without waiting for the
  // collapse animation. Zero can also be the very first estimate, while
  // the send is still sliding. Never interrupt that slide with a bottom jump.
  const releaseAtEnd = useCallback(
    (offset: number) => {
      if (!mounted || naturalHeight !== 0 || !isAIGenerating || isSend) return;
      const list = virtuaRef.current;
      if (list && list.scrollSize - list.viewportSize - offset > AUTO_SCROLL_REATTACH_THRESHOLD) {
        // A tall prompt stays readable at its start until the reader reaches
        // the bottom. A large reply chunk can cross the boundary in one frame.
        if (userMessageIndex === null || !pinRef.current) return;
        const row = headerOffset + userMessageIndex;
        if (list.getItemSize(row) >= list.viewportSize || offset < list.getItemOffset(row) - 1)
          return;
      }
      setMounted(false);
    },
    [
      headerOffset,
      isAIGenerating,
      isSend,
      mounted,
      naturalHeight,
      pinRef,
      setMounted,
      userMessageIndex,
      virtuaRef,
    ],
  );

  useLayoutEffect(() => {
    releaseAtEnd(virtuaRef.current?.scrollOffset ?? 0);
  }, [releaseAtEnd, virtuaRef]);

  const onScrollOffset = useCallback(
    (offset: number, hasUserIntent?: boolean) => {
      handleShrink(offset, hasUserIntent);
      releaseAtEnd(offset);
    },
    [handleShrink, releaseAtEnd],
  );

  // Leave a measured zero in virtua after the stream fills the viewport.
  // Re-inserting this row after a fold would briefly add an estimated item
  // to the scroll range. A zero-height slot does not own auto-follow.
  const showSpacer =
    naturalHeight !== null && (mounted || (userMessageIndex !== null && naturalHeight === 0));
  const listData = useMemo(
    () => (showSpacer ? [...dataSource, CONVERSATION_SPACER_ID] : dataSource),
    [dataSource, showSpacer],
  );

  return {
    isScrollShrinking,
    isSpacerMessage: (id: string) => id === CONVERSATION_SPACER_ID,
    listData,
    onScrollOffset,
    // Keep the floor even when the workflow has consumed the spacer. If it
    // folds to a short answer, the next measurement is already a frame late.
    pinnedOffset: userMessageIndex !== null && showSpacer && !isScrollShrinking ? userOffset : 0,
    registerSpacerNode,
    spacerActive,
    spacerHeight: renderedHeight,
  };
};
