'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { sx } from '@/styles/sx';

const CARD_WIDTH = 340;
const EDGE = 12;
const GAP = 8;

const styles = stylex.create({
  card: {
    position: 'absolute',
    zIndex: 11,
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    maxHeight: 420,
    padding: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    outline: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
});

interface FloatingCardProps {
  children: ReactNode;
  /** The run the card belongs to; null while the body does not have it. */
  getRange: () => Range | null;
  onDismiss?: () => void;
  /** Changes when the body was measured again. */
  revision: number;
  /** The positioned scroll container of the body; the card scrolls with the text in it. */
  scrollRef: RefObject<HTMLElement | null>;
}

/** A comment on one run, shown right below it. */
const FloatingCard = ({
  children,
  getRange,
  onDismiss,
  revision,
  scrollRef,
}: FloatingCardProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; width: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const place = () => {
      const run = [...(getRange()?.getClientRects() ?? [])].at(-1);
      if (!run) return setPosition(null);
      const box = scroll.getBoundingClientRect();
      const width = Math.min(CARD_WIDTH, scroll.clientWidth - EDGE * 2);
      const left = Math.max(EDGE, Math.min(run.left - box.left, scroll.clientWidth - width - EDGE));
      setPosition({ left, top: run.bottom - box.top + scroll.scrollTop + GAP, width });
    };
    place();
    // Dragging the panel's edge reflows the text.
    const observer = new ResizeObserver(place);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [getRange, revision, scrollRef]);

  const placed = !!position;
  const dismissable = !!onDismiss;
  useEffect(() => {
    if (!placed) return;
    ref.current?.scrollIntoView({ block: 'nearest' });
    // Escape closes it from here; a composer in it takes the caret by itself.
    if (dismissable) ref.current?.focus({ preventScroll: true });
  }, [dismissable, placed]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || !onDismiss) return;
    // Only a press on the page closes it: menus, mentions and confirmations opened from the card
    // are rendered elsewhere.
    const onPointerDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onDismiss();
    };
    scroll.addEventListener('pointerdown', onPointerDown, true);
    return () => scroll.removeEventListener('pointerdown', onPointerDown, true);
  }, [onDismiss, scrollRef]);

  if (!position) return null;

  return (
    <Flexbox
      ref={ref}
      tabIndex={-1}
      {...sx(styles.card, position)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        onDismiss?.();
      }}
    >
      {children}
    </Flexbox>
  );
};

export default FloatingCard;
