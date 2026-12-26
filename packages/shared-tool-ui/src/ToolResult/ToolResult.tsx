'use client';

import { cx, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';

/** Longest a section grows before it scrolls on its own. */
export const TOOL_RESULT_MAX_HEIGHT = 240;

const styles = stylex.create({
  body: (maxHeight: number) => ({ maxHeight, overflow: 'auto' }),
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

export interface ToolResultSectionProps {
  /** A control that belongs to this section, at the end of the label's line. */
  action?: ReactNode;
  children?: ReactNode;
  /** Drop the padding, for content that brings its own rows or gutter. */
  flush?: boolean;
  /**
   * What this part is, when the content alone does not tell (instruction next to
   * reply, arguments next to response). Never repeat the title row here.
   */
  label?: ReactNode;
  /** `false` when the content scrolls by itself or must never be cut. */
  maxHeight?: number | false;
}

export const ToolResultSection = memo<ToolResultSectionProps>(
  ({ action, children, flush, label, maxHeight = TOOL_RESULT_MAX_HEIGHT }) => (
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
        <div {...stylex.props(styles.body(maxHeight))}>{children}</div>
      )}
    </div>
  ),
);

ToolResultSection.displayName = 'ToolResultSection';
