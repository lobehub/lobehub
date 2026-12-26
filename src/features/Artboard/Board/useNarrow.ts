import { type RefObject, useLayoutEffect, useState } from 'react';

const NARROW_WIDTH = 768;

/**
 * Whether the board is too narrow for its header to fit one row, or undefined before it is
 * measured. Only a crossing re-renders: a pane resized by dragging changes its width every frame.
 */
export const useNarrow = (ref: RefObject<HTMLElement | null>) => {
  const [narrow, setNarrow] = useState<boolean>();

  // Measured before the first paint, so a narrow board never flashes its one-row header.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setNarrow(el.clientWidth < NARROW_WIDTH);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setNarrow(entry.contentRect.width < NARROW_WIDTH);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return narrow;
};
