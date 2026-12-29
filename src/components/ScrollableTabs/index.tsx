'use client';

import { ScrollShadow, Tabs, type TabsProps } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { type CSSProperties, useEffect, useRef } from 'react';

const styles = stylex.create({
  scroller: { flex: 'none', maxWidth: '100%', minWidth: 0 },
  // Sized by its tabs, so the row scrolls instead of the tabs being clipped or
  // the whole page growing past the screen.
  tabs: { flex: 'none', minWidth: '100%', width: 'max-content' },
});

interface ScrollableTabsProps extends TabsProps {
  /** Style of the scrolling row, not of the tabs inside it. */
  wrapperStyle?: CSSProperties;
}

/**
 * `Tabs` that scroll sideways on their own when they are wider than the page.
 * The edge fades while more tabs are beyond it, and the active tab is scrolled
 * into view, so a deep link never opens on a tab nobody can see.
 */
const ScrollableTabs = ({ activeKey, wrapperStyle, ...rest }: ScrollableTabsProps) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const scroller = ref.current;
    const active = scroller?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!scroller || !active) return;
    const { left, right } = active.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    // Only this row moves; `scrollIntoView` would also scroll the page to it.
    if (left < view.left || right > view.right)
      scroller.scrollLeft += left - view.left - (view.width - (right - left)) / 2;
  }, [activeKey]);

  return (
    <ScrollShadow
      hideScrollBar
      className={stylex.props(styles.scroller).className}
      orientation={'horizontal'}
      ref={ref}
      size={8}
      style={wrapperStyle}
    >
      <Tabs activeKey={activeKey} className={stylex.props(styles.tabs).className} {...rest} />
    </ScrollShadow>
  );
};

export default ScrollableTabs;
