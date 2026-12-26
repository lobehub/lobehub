'use client';

import { cx, Icon, type IconProps, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRight, Circle, CircleArrowRight, CircleCheckBig, CircleX } from 'lucide-react';
import {
  type ComponentPropsWithoutRef,
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { ToolResultSection, type ToolResultSectionProps } from './ToolResult';

const styles = stylex.create({
  actions: { display: 'inline-flex', flexShrink: 0, gap: '4px', alignItems: 'center' },
  clickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    outlineOffset: '-2px',
  },
  chevron: {
    color: cssVar.colorTextTertiary,
    transitionDuration: '0.15s',
    transitionProperty: 'transform',
  },
  chevronOpen: { transform: 'rotate(90deg)' },
  description: { fontSize: '12px', color: cssVar.colorTextTertiary },
  detail: {
    borderBlockWidth: '1px',
    borderBlockStyle: 'solid',
    borderBlockColor: cssVar.colorBorderSecondary,
  },
  fieldLabel: { fontSize: '12px', lineHeight: '22px', color: cssVar.colorTextTertiary },
  fieldValue: { minWidth: '0', lineHeight: '22px', overflowWrap: 'anywhere' },
  fields: {
    display: 'grid',
    gridTemplateColumns: 'minmax(64px, max-content) 1fr',
    rowGap: '4px',
    columnGap: '16px',
  },
  icon: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
  },
  link: { color: 'inherit' },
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

/** Longest a list grows when its rows unfold. */
export const TOOL_RESULT_FOLD_MAX_HEIGHT = 480;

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
  /** Controls of their own, such as a button. A mark that only hints at `onClick` is `trailingIcon`. */
  actions?: ReactNode;
  className?: string;
  /** The row starts unfolded. */
  defaultOpen?: boolean;
  description?: ReactNode;
  /** How many lines the description may take. */
  descriptionRows?: number;
  /**
   * Sections the row unfolds to. Give the list `TOOL_RESULT_FOLD_MAX_HEIGHT`, so
   * what unfolds has room.
   */
  detail?: ReactNode;
  /** Why this item failed while the others did not. Takes the description's place, never cut. */
  error?: ReactNode;
  /** The item's own mark: a file icon, an avatar, a favicon. */
  icon?: ReactNode;
  /** Makes the row a real link, so it can be opened in a new tab or copied. */
  linkProps?: ComponentPropsWithoutRef<'a'>;
  /** Trailing figure: a size, a time, a count. */
  meta?: ReactNode;
  onClick?: () => void;
  /** States right after the name, such as a source or `Installed`. */
  tags?: ReactNode;
  title: ReactNode;
  /** Where `onClick` leads: an arrow, a side panel. Part of the row, so it opens it too. */
  trailingIcon?: IconProps['icon'];
  /** The title is a sentence, not a name: show all of it. */
  wrap?: boolean;
}

const hasValue = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== '';

const isText = (node: ReactNode) => typeof node === 'string' || typeof node === 'number';

export const ToolResultRow = memo<ToolResultRowProps>(
  ({
    actions,
    className,
    defaultOpen = false,
    description,
    descriptionRows = 1,
    detail,
    error,
    icon,
    linkProps,
    meta,
    onClick,
    tags,
    title,
    trailingIcon,
    wrap,
  }) => {
    const [open, setOpen] = useState(defaultOpen);
    const handleClick = detail ? () => setOpen((value) => !value) : onClick;

    const rowClassName = cx(
      stylex.props(
        styles.row,
        (!!handleClick || !!linkProps) && styles.clickable,
        !!linkProps && styles.link,
      ).className,
      className,
    );

    const content = (
      <>
        {icon && <span {...stylex.props(styles.icon)}>{icon}</span>}
        <div {...stylex.props(styles.main)}>
          <div {...stylex.props(styles.title)}>
            {wrap ? (
              <span {...stylex.props(styles.stepText)}>{title}</span>
            ) : (
              <Text ellipsis title={isText(title) ? String(title) : undefined}>
                {title}
              </Text>
            )}
            {tags && <span {...stylex.props(styles.tags)}>{tags}</span>}
          </div>
          {error ? (
            <div {...stylex.props(styles.description, styles.stepText)}>{error}</div>
          ) : (
            description && (
              <Text
                className={stylex.props(styles.description).className}
                ellipsis={descriptionRows > 1 ? { rows: descriptionRows } : true}
                title={isText(description) ? String(description) : undefined}
              >
                {description}
              </Text>
            )
          )}
        </div>
        {hasValue(meta) && <span {...stylex.props(styles.meta)}>{meta}</span>}
        {error && <Icon color={cssVar.colorError} icon={CircleX} />}
        {actions && (
          // A control of its own: using it neither opens nor unfolds the row.
          <span {...stylex.props(styles.actions)} onClick={(event) => event.stopPropagation()}>
            {actions}
          </span>
        )}
        {trailingIcon && <Icon color={cssVar.colorTextTertiary} icon={trailingIcon} />}
        {detail && (
          <Icon
            className={stylex.props(styles.chevron, open && styles.chevronOpen).className}
            icon={ChevronRight}
          />
        )}
      </>
    );

    if (linkProps)
      return (
        <a rel={'noreferrer'} target={'_blank'} {...linkProps} className={rowClassName}>
          {content}
        </a>
      );

    const row = (
      <div
        className={rowClassName}
        {...(handleClick && {
          'aria-expanded': detail ? open : undefined,
          'onClick': handleClick,
          'onKeyDown': (event: KeyboardEvent) => {
            if (event.target !== event.currentTarget || event.key !== 'Enter') return;
            handleClick();
          },
          'role': 'button',
          'tabIndex': 0,
        })}
      >
        {content}
      </div>
    );
    if (!detail) return row;

    return (
      <>
        {row}
        {open && <div {...stylex.props(styles.detail)}>{detail}</div>}
      </>
    );
  },
);

ToolResultRow.displayName = 'ToolResultRow';

/** Rows on their way, while a search or a listing runs. */
export const ToolResultLoadingRows = memo<{ rows?: number }>(({ rows = 3 }) => (
  <ToolResultList>
    {Array.from({ length: rows }, (_, index) => (
      <div {...stylex.props(styles.row)} key={index}>
        <Skeleton height={16} width={16} />
        <Skeleton height={14} width={`${60 - (index % 3) * 12}%`} />
      </div>
    ))}
  </ToolResultList>
));

ToolResultLoadingRows.displayName = 'ToolResultLoadingRows';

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
