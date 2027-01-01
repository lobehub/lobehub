import { type RefObject, useLayoutEffect } from 'react';

import { isSingleLineContent } from './singleLine';

/**
 * Tracks whether the bubble holds a single line, so a one-line message can take the
 * capsule shape. Inline padding must be the same in both shapes: if it changed, the
 * new width could rewrap the line and flip the shape back.
 */
export const useSingleLine = (ref: RefObject<HTMLElement | null>, enabled: boolean) => {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;

    const measure = () => {
      const style = getComputedStyle(element);
      const contentHeight =
        element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      const singleLine = isSingleLineContent({
        contentHeight,
        fontSize: parseFloat(style.fontSize),
      });
      // Only the corners change. Keep measurement out of React's message render cycle.
      element.style.borderRadius = singleLine ? '999px' : '';
    };

    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      element.style.removeProperty('border-radius');
    };
  }, [enabled, ref]);
};
