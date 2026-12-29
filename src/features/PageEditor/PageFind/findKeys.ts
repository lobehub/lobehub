export type PageFindKeyAction = 'close' | 'next' | 'prev';

/** What a key pressed in the page find input does — browser find-bar conventions. */
export const resolvePageFindKey = (
  key: string,
  shiftKey: boolean,
): PageFindKeyAction | undefined => {
  if (key === 'Enter') return shiftKey ? 'prev' : 'next';
  if (key === 'ArrowDown') return 'next';
  if (key === 'ArrowUp') return 'prev';
  if (key === 'Escape') return 'close';
  return undefined;
};

/**
 * Safari fires the confirming keydown after `compositionend` with `keyCode === 229`,
 * so check both flags before acting on Enter or Escape inside an IME session.
 */
export const isImeComposingKeyEvent = (event: {
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean };
}): boolean => Boolean(event.nativeEvent?.isComposing) || event.keyCode === 229;

export interface PageFindKeyEvent {
  key: string;
  keyCode?: number;
  nativeEvent?: {
    isComposing?: boolean;
    stopImmediatePropagation?: () => void;
  };
  preventDefault: () => void;
  shiftKey: boolean;
  stopPropagation: () => void;
}

export interface PageFindKeyHandlers {
  onClose: () => void;
  onStep: (delta: 1 | -1) => void;
}

/**
 * Handle navigation and Escape inside the page find input. Stops native
 * Escape propagation so closing the bar inside DocumentModal never dismisses
 * the modal behind it.
 */
export const handlePageFindKeyDown = (
  event: PageFindKeyEvent,
  handlers: PageFindKeyHandlers,
): PageFindKeyAction | undefined => {
  if (isImeComposingKeyEvent(event)) return undefined;
  const action = resolvePageFindKey(event.key, event.shiftKey);
  if (!action) return undefined;

  event.preventDefault();
  event.stopPropagation();
  if (action === 'close') {
    event.nativeEvent?.stopImmediatePropagation?.();
    handlers.onClose();
  } else {
    handlers.onStep(action === 'next' ? 1 : -1);
  }
  return action;
};
