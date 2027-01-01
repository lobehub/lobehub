import { type RefObject, useLayoutEffect, useState } from 'react';

import { isSingleLineContent } from './singleLine';

/**
 * Tracks whether the bubble holds a single line, so a one-line message can take the
 * capsule shape. Inline padding must be the same in both shapes: if it changed, the
 * new width could rewrap the line and flip the shape back.
 */
export const useSingleLine = (ref: RefObject<HTMLElement | null>, enabled: boolean) => {
  const [singleLine, setSingleLine] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;

    const measure = () => {
      const style = getComputedStyle(element);
      const contentHeight =
        element.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      setSingleLine(isSingleLineContent({ contentHeight, fontSize: parseFloat(style.fontSize) }));
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [enabled, ref]);

  return enabled && singleLine;
};
