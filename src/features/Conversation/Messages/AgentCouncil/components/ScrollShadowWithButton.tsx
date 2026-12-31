import { type FlexboxProps } from '@lobehub/ui';
import { Button, Flexbox, ScrollShadow } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { columnStep, countHiddenColumns, SCROLL_COLUMN_ATTRIBUTE } from './columnScroll';

const styles = stylex.create({
  button: {
    position: 'absolute',
    zIndex: 10,
    insetBlockStart: '50%',
    transform: 'translateY(-50%)',
  },
  // The columns size themselves by the visible width, not by their own total.
  container: {
    position: 'relative',
    containerType: 'inline-size',
  },
  leftButton: {
    insetInlineStart: '8px',
  },
  rightButton: {
    insetInlineEnd: '8px',
  },
});

const INITIAL_SCROLL = { after: 0, before: 0, canScrollLeft: false, canScrollRight: false };

/**
 * A row of columns that may be wider than its place. The buttons stay visible
 * and say how many columns are out of view: nothing else tells that they exist.
 */
const ScrollShadowWithButton = ({ children, ...rest }: FlexboxProps) => {
  const { t } = useTranslation('chat');
  const contentRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(INITIAL_SCROLL);

  const measure = useCallback(() => {
    const container = scrollRef.current;
    if (!container) return;
    return {
      columns: [...container.querySelectorAll(`[${SCROLL_COLUMN_ATTRIBUTE}]`)].map((column) =>
        column.getBoundingClientRect(),
      ),
      container,
      viewport: container.getBoundingClientRect(),
    };
  }, []);

  const checkScrollability = useCallback(() => {
    const measured = measure();
    if (!measured) return;

    const { clientWidth, scrollLeft, scrollWidth } = measured.container;
    const next = {
      ...countHiddenColumns(measured.viewport, measured.columns),
      canScrollLeft: scrollLeft > 1,
      canScrollRight: scrollLeft + clientWidth < scrollWidth - 1,
    };
    setScroll((prev) =>
      prev.after === next.after &&
      prev.before === next.before &&
      prev.canScrollLeft === next.canScrollLeft &&
      prev.canScrollRight === next.canScrollRight
        ? prev
        : next,
    );
  }, [measure]);

  // Members join while they start, and a side panel changes the visible width.
  // Observing reports the first size too.
  useEffect(() => {
    const observer = new ResizeObserver(checkScrollability);
    if (scrollRef.current) observer.observe(scrollRef.current);
    if (contentRef.current) observer.observe(contentRef.current);
    return () => observer.disconnect();
  }, [checkScrollability]);

  const scrollByColumn = (direction: -1 | 1) => {
    const measured = measure();
    measured?.container.scrollBy({
      behavior: 'smooth',
      left: direction * columnStep(measured.viewport, measured.columns),
    });
  };

  return (
    <Flexbox
      horizontal
      width={'100%'}
      {...rest}
      className={stylex.props(styles.container).className}
    >
      {scroll.canScrollLeft && (
        <Button
          aria-label={scroll.before > 0 ? undefined : t('group.council.previous')}
          className={stylex.props(styles.button, styles.leftButton).className}
          icon={ChevronLeft}
          shape={scroll.before > 0 ? 'round' : 'circle'}
          onClick={() => scrollByColumn(-1)}
        >
          {scroll.before > 0 ? t('group.council.more', { count: scroll.before }) : undefined}
        </Button>
      )}
      <ScrollShadow
        hideScrollBar
        offset={16}
        orientation={'horizontal'}
        ref={scrollRef}
        size={16}
        width={'100%'}
        onScroll={checkScrollability}
      >
        <div ref={contentRef} style={{ minWidth: '100%', width: 'max-content' }}>
          {children}
        </div>
      </ScrollShadow>
      {scroll.canScrollRight && (
        <Button
          aria-label={scroll.after > 0 ? undefined : t('group.council.next')}
          className={stylex.props(styles.button, styles.rightButton).className}
          icon={ChevronRight}
          iconPosition={'end'}
          shape={scroll.after > 0 ? 'round' : 'circle'}
          onClick={() => scrollByColumn(1)}
        >
          {scroll.after > 0 ? t('group.council.more', { count: scroll.after }) : undefined}
        </Button>
      )}
    </Flexbox>
  );
};

export default ScrollShadowWithButton;
