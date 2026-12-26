'use client';

import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheckBig, CircleX, Clock } from 'lucide-react';
import { memo, type ReactNode } from 'react';

import { ToolResultSection } from './ToolResult';

const styles = stylex.create({
  detail: { color: cssVar.colorTextSecondary, overflowWrap: 'anywhere' },
  empty: { color: cssVar.colorTextTertiary },
  icon: { display: 'inline-flex', flexShrink: 0, alignItems: 'center', height: '22px' },
  row: { display: 'flex', gap: '8px', alignItems: 'flex-start', lineHeight: '22px' },
  text: { minWidth: '0', overflowWrap: 'anywhere' },
});

const TONES = {
  error: { color: cssVar.colorError, icon: CircleX },
  success: { color: cssVar.colorSuccess, icon: CircleCheckBig },
  waiting: { color: cssVar.colorTextTertiary, icon: Clock },
} as const;

export interface ToolResultStatusProps {
  /** Why, or what to do next. */
  children?: ReactNode;
  title: ReactNode;
  tone: keyof typeof TONES;
}

/**
 * How it ended, when the title row cannot say: delivered, waiting for someone,
 * refused. Only the icon is colored, so an error stays readable at any length.
 */
export const ToolResultStatus = memo<ToolResultStatusProps>(({ children, title, tone }) => (
  <ToolResultSection>
    <div {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.icon)}>
        <Icon icon={TONES[tone].icon} style={{ color: TONES[tone].color }} />
      </span>
      <div {...stylex.props(styles.text)}>
        <div>{title}</div>
        {children && <div {...stylex.props(styles.detail)}>{children}</div>}
      </div>
    </div>
  </ToolResultSection>
));

ToolResultStatus.displayName = 'ToolResultStatus';

/** Nothing came back. One quiet line, no illustration. */
export const ToolResultEmpty = memo<{ children: ReactNode }>(({ children }) => (
  <ToolResultSection>
    <span {...stylex.props(styles.empty)}>{children}</span>
  </ToolResultSection>
));

ToolResultEmpty.displayName = 'ToolResultEmpty';
