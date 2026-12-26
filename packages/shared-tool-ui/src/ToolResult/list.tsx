'use client';

import { cx, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Circle, CircleArrowRight, CircleCheckBig } from 'lucide-react';
import { Fragment, type KeyboardEvent, memo, type ReactNode, useLayoutEffect, useRef } from 'react';

import { ToolResultSection, type ToolResultSectionProps } from './ToolResult';

const styles = stylex.create({
  actions: { display: 'inline-flex', flexShrink: 0, gap: '4px', alignItems: 'center' },
  clickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    outlineOffset: '-2px',
  },
  description: { fontSize: '12px', color: cssVar.colorTextTertiary },
  fieldLabel: { fontSize: '12px', lineHeight: '22px', color: cssVar.colorTextTertiary },
  fieldValue: { minWidth: '0', lineHeight: '22px', overflowWrap: 'anywhere' },
  fields: {
    display: 'grid',
    gridTemplateColumns: 'minmax(64px, max-content) 1fr',
    rowGap: '4px',
    columnGap: '16px',
  },
  icon: { display: 'inline-flex', flexShrink: 0, alignItems: 'center' },
  list: { paddingBlock: '4px' },
  main: { overflow: 'hidden', flex: '1', minWidth: '0' },
  meta: {
    flexShrink: 0,
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  row: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    minHeight: '22px',
    paddingBlock: '4px',
    paddingInline: '12px',
  },
  stepDone: { color: cssVar.colorTextTertiary },
  stepNow: { color: cssVar.colorText },
  stepText: { minWidth: '0', overflowWrap: 'anywhere' },
  stepTodo: { color: cssVar.colorTextSecondary },
  tags: { display: 'inline-flex', flexShrink: 0, gap: '4px', alignItems: 'center' },
  title: { display: 'flex', gap: '6px', alignItems: 'center', minWidth: '0' },
});

type SectionProps = Pick<ToolResultSectionProps, 'action' | 'label' | 'maxHeight' | 'scrollRef'>;

export interface ToolResultListProps extends SectionProps {
  children: ReactNode;
}

/** Files, agents, pages, models: one `ToolResultRow` each, no lines between. */
export const ToolResultList = memo<ToolResultListProps>(({ children, ...section }) => (
  <ToolResultSection flush {...section}>
    <div {...stylex.props(styles.list)}>{children}</div>
  </ToolResultSection>
));

ToolResultList.displayName = 'ToolResultList';

export interface ToolResultRowProps {
  actions?: ReactNode;
  className?: string;
  description?: ReactNode;
  /** The item's own mark: a file icon, an avatar, a favicon. */
  icon?: ReactNode;
  /** Trailing figure: a size, a time, a count. */
  meta?: ReactNode;
  onClick?: () => void;
  /** States right after the name, such as a source or `Installed`. */
  tags?: ReactNode;
  title: ReactNode;
}

const isText = (node: ReactNode) => typeof node === 'string' || typeof node === 'number';

export const ToolResultRow = memo<ToolResultRowProps>(
  ({ actions, className, description, icon, meta, onClick, tags, title }) => (
    <div
      className={cx(stylex.props(styles.row, !!onClick && styles.clickable).className, className)}
      {...(onClick && {
        onClick,
        onKeyDown: (event: KeyboardEvent) => {
          if (event.target !== event.currentTarget || event.key !== 'Enter') return;
          onClick();
        },
        role: 'button',
        tabIndex: 0,
      })}
    >
      {icon && <span {...stylex.props(styles.icon)}>{icon}</span>}
      <div {...stylex.props(styles.main)}>
        <div {...stylex.props(styles.title)}>
          <Text ellipsis title={isText(title) ? String(title) : undefined}>
            {title}
          </Text>
          {tags && <span {...stylex.props(styles.tags)}>{tags}</span>}
        </div>
        {description && (
          <Text
            ellipsis
            className={stylex.props(styles.description).className}
            title={isText(description) ? String(description) : undefined}
          >
            {description}
          </Text>
        )}
      </div>
      {meta !== undefined && meta !== null && meta !== '' && (
        <span {...stylex.props(styles.meta)}>{meta}</span>
      )}
      {actions && <span {...stylex.props(styles.actions)}>{actions}</span>}
    </div>
  ),
);

ToolResultRow.displayName = 'ToolResultRow';

export type ToolResultStepStatus = 'completed' | 'processing' | 'todo';

export interface ToolResultStepsProps extends SectionProps {
  items: { status: ToolResultStepStatus; text: ReactNode }[];
}

const STEP_ICONS = {
  completed: { color: cssVar.colorSuccess, icon: CircleCheckBig },
  processing: { color: cssVar.colorInfo, icon: CircleArrowRight },
  todo: { color: cssVar.colorTextQuaternary, icon: Circle },
} as const;

/**
 * A plan and how far it got. The title row carries the current step and the
 * count. A long plan opens at the current step, with the one before it in view.
 */
export const ToolResultSteps = memo<ToolResultStepsProps>(({ items, ...section }) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const processing = items.findIndex(({ status }) => status === 'processing');
  const current = processing < 0 ? items.findIndex(({ status }) => status === 'todo') : processing;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const before = scroller?.querySelectorAll<HTMLElement>('[data-status]')[current - 1];
    if (scroller && before) scroller.scrollTop = before.offsetTop;
  }, [current]);

  return (
    <ToolResultList {...section} scrollRef={scrollRef}>
      {items.map(({ status, text }, index) => (
        <div {...stylex.props(styles.row)} data-status={status} key={index}>
          <Icon icon={STEP_ICONS[status].icon} style={{ color: STEP_ICONS[status].color }} />
          <span
            {...stylex.props(
              styles.stepText,
              status === 'completed' && styles.stepDone,
              status === 'processing' && styles.stepNow,
              status === 'todo' && styles.stepTodo,
            )}
          >
            {text}
          </span>
        </div>
      ))}
    </ToolResultList>
  );
});

ToolResultSteps.displayName = 'ToolResultSteps';

export interface ToolResultFieldsProps extends SectionProps {
  /** Entries without a value are dropped. */
  items: { label: ReactNode; value?: ReactNode }[];
}

const hasValue = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== '';

/** Short label and value pairs. Give a long value its own section with a label instead. */
export const ToolResultFields = memo<ToolResultFieldsProps>(({ items, ...section }) => {
  const filled = items.filter(({ value }) => hasValue(value));
  if (filled.length === 0) return null;

  return (
    <ToolResultSection {...section}>
      <div {...stylex.props(styles.fields)}>
        {filled.map(({ label, value }, index) => (
          <Fragment key={index}>
            <span {...stylex.props(styles.fieldLabel)}>{label}</span>
            <div {...stylex.props(styles.fieldValue)}>{value}</div>
          </Fragment>
        ))}
      </div>
    </ToolResultSection>
  );
});

ToolResultFields.displayName = 'ToolResultFields';
