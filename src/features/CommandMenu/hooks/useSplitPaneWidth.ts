import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

export const SPLIT_LIST_WIDTH_STORAGE_KEY = 'lobe-cmdk-split-list-ratio';
export const DEFAULT_SPLIT_LIST_RATIO = 44;
export const MIN_SPLIT_LIST_RATIO = 28;
export const MAX_SPLIT_LIST_RATIO = 68;
const KEYBOARD_STEP = 2;

export const clampSplitRatio = (value: number): number => {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_LIST_RATIO;
  return Math.min(MAX_SPLIT_LIST_RATIO, Math.max(MIN_SPLIT_LIST_RATIO, value));
};

export const readStoredSplitRatio = (): number => {
  if (typeof window === 'undefined') return DEFAULT_SPLIT_LIST_RATIO;
  try {
    const raw = window.localStorage.getItem(SPLIT_LIST_WIDTH_STORAGE_KEY);
    if (raw === null) return DEFAULT_SPLIT_LIST_RATIO;
    const parsed = Number(raw);
    return clampSplitRatio(parsed);
  } catch {
    return DEFAULT_SPLIT_LIST_RATIO;
  }
};

export const writeStoredSplitRatio = (ratio: number): void => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SPLIT_LIST_WIDTH_STORAGE_KEY, String(clampSplitRatio(ratio)));
  } catch {
    // Ignore storage quota or restricted-context failures
  }
};

export const computeSplitRatioFromDrag = ({
  clientX,
  containerLeft,
  containerWidth,
}: {
  clientX: number;
  containerLeft: number;
  containerWidth: number;
}): number => {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return DEFAULT_SPLIT_LIST_RATIO;
  return clampSplitRatio(((clientX - containerLeft) / containerWidth) * 100);
};

export type SplitDividerFocusAction = 'focus-divider' | 'focus-input' | 'none';

/**
 * Keeps `Tab` / `Shift+Tab` cycling filter chips while focus is in the search
 * input, lets `F6` toggle focus onto the split divider, and returns focus to
 * the input when leaving the divider via `Tab`, `Shift+Tab`, or `Escape`.
 */
export const resolveSplitDividerFocusAction = ({
  isDividerFocused,
  key,
  showSplitPane,
}: {
  isDividerFocused: boolean;
  key: string;
  showSplitPane: boolean;
}): SplitDividerFocusAction => {
  if (!showSplitPane) return 'none';
  if (key === 'F6') return isDividerFocused ? 'focus-input' : 'focus-divider';
  if (isDividerFocused && (key === 'Tab' || key === 'Escape')) return 'focus-input';
  return 'none';
};

export const useSplitPaneWidth = (containerRef: RefObject<HTMLElement | null>) => {
  const [listRatio, setListRatio] = useState<number>(() => readStoredSplitRatio());
  const [isDragging, setIsDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  const persistRatio = useCallback((next: number) => {
    const clamped = clampSplitRatio(next);
    setListRatio(clamped);
    writeStoredSplitRatio(clamped);
  }, []);

  const onDividerPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const container = containerRef.current;
      if (!container || event.button !== 0) return;
      event.preventDefault();
      cleanupRef.current?.();

      const { left: containerLeft, width: containerWidth } = container.getBoundingClientRect();
      if (containerWidth <= 0) return;

      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      setIsDragging(true);

      let latestRatio = computeSplitRatioFromDrag({
        clientX: event.clientX,
        containerLeft,
        containerWidth,
      });

      const handleMove = (moveEvent: PointerEvent) => {
        latestRatio = computeSplitRatioFromDrag({
          clientX: moveEvent.clientX,
          containerLeft,
          containerWidth,
        });
        setListRatio(latestRatio);
      };

      const finish = (shouldPersist: boolean) => {
        window.removeEventListener('pointermove', handleMove);
        window.removeEventListener('pointerup', handleUp);
        window.removeEventListener('pointercancel', handleCancel);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setIsDragging(false);
        cleanupRef.current = null;
        if (shouldPersist) writeStoredSplitRatio(latestRatio);
      };

      const handleUp = () => finish(true);
      const handleCancel = () => finish(false);

      cleanupRef.current = () => finish(false);
      window.addEventListener('pointermove', handleMove);
      window.addEventListener('pointerup', handleUp);
      window.addEventListener('pointercancel', handleCancel);
    },
    [containerRef],
  );

  const onDividerDoubleClick = useCallback(() => {
    persistRatio(DEFAULT_SPLIT_LIST_RATIO);
  }, [persistRatio]);

  const onDividerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        persistRatio(listRatio - KEYBOARD_STEP);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        persistRatio(listRatio + KEYBOARD_STEP);
      } else if (event.key === 'Home') {
        event.preventDefault();
        persistRatio(DEFAULT_SPLIT_LIST_RATIO);
      }
    },
    [listRatio, persistRatio],
  );

  return {
    isDragging,
    listRatio,
    onDividerDoubleClick,
    onDividerKeyDown,
    onDividerPointerDown,
  };
};
