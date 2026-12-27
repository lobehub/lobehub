'use client';

import { cx, ScrollShadow, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, type Ref, useEffect, useRef } from 'react';

/** Longest a section grows before it scrolls on its own. */
export const TOOL_RESULT_MAX_HEIGHT = 240;

const styles = stylex.create({
  flush: { paddingBlock: '0', paddingInline: '0' },
  label: { fontSize: '12px', color: cssVar.colorTextTertiary },
  labelRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: '20px',
    marginBlockEnd: '4px',
  },
  labelRowFlush: { paddingBlockStart: '8px', paddingInline: '12px' },
  root: {
    // Every part had nothing to say: no empty outline is left behind.
    display: { 'default': 'block', ':empty': 'none' },
    overflow: 'hidden',
    boxSizing: 'border-box',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '8px',
  },
  section: {
    minWidth: '0',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderBlockStartWidth: { 'default': '1px', ':first-child': '0' },
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
});

export interface ToolResultProps {
  children: ReactNode;
  className?: string;
  id?: string;
}

/**
 * The one surface an expanded tool call draws: a single outline, no fill, no
 * header. The title row above it already says what was done and to what, so a
 * Render only adds what that row cannot hold.
 *
 * Its children are `ToolResultSection`s, or the ready-made ones built on it
 * (`ToolResultCode`, `ToolResultList`, …). Hairlines between them come for free;
 * nothing inside brings a second box.
 */
export const ToolResult = memo<ToolResultProps>(({ children, className, id }) => (
  <div className={cx(stylex.props(styles.root).className, className)} id={id}>
    {children}
  </div>
));

ToolResult.displayName = 'ToolResult';

/** Keep the end in sight while content is being written, until the reader scrolls up. */
const FollowEnd = memo<{ children?: ReactNode }>(({ children }) => {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const content = ref.current;
    const scroller = content?.parentElement;
    if (!content || !scroller) return;

    let atEnd = true;
    const onScroll = () => {
      atEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 24;
    };
    const observer = new ResizeObserver(() => {
      if (atEnd) scroller.scrollTop = scroller.scrollHeight;
    });

    scroller.addEventListener('scroll', onScroll);
    observer.observe(content);
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      observer.disconnect();
    };
  }, []);

  return <div ref={ref}>{children}</div>;
});

FollowEnd.displayName = 'ToolResultFollowEnd';

export interface ToolResultSectionProps {
  /** A control that belongs to this section, at the end of the label's line. */
  action?: ReactNode;
  children?: ReactNode;
  /** Drop the padding, for content that brings its own rows or gutter. */
  flush?: boolean;
  /** Content is still being written: scroll along with its end. */
  follow?: boolean;
  /**
   * What this part is, when the content alone does not tell (instruction next to
   * reply, arguments next to response). Never repeat the title row here.
   */
  label?: ReactNode;
  /** `false` when the content scrolls by itself or must never be cut. */
  maxHeight?: number | false;
  /** The element that scrolls. */
  scrollRef?: Ref<HTMLDivElement>;
}

export const ToolResultSection = memo<ToolResultSectionProps>(
  ({ action, children, flush, follow, label, maxHeight = TOOL_RESULT_MAX_HEIGHT, scrollRef }) => (
    <div {...stylex.props(styles.section, flush && styles.flush)}>
      {(label || action) && (
        <div {...stylex.props(styles.labelRow, flush && styles.labelRowFlush)}>
          <Text className={stylex.props(styles.label).className}>{label}</Text>
          {action}
        </div>
      )}
      {maxHeight === false ? (
        children
      ) : (
        // The faded edge is what tells there is more: scrollbars are hidden until used.
        <ScrollShadow ref={scrollRef} style={{ maxHeight }}>
          {follow ? <FollowEnd>{children}</FollowEnd> : children}
        </ScrollShadow>
      )}
    </div>
  ),
);

ToolResultSection.displayName = 'ToolResultSection';
