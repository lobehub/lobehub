import { Accordion, Center, Empty, Flexbox, Icon, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';

import AsyncError from '@/components/AsyncError';
import { SkeletonList } from '@/components/Skeleton/NavPanel/List';
import { sidebarRow } from '@/styles/density.stylex';

import { skillSectionHeaderMarker } from './markers.stylex';

export interface SkillSectionHeader {
  /** Independent header action, outside the accordion's collapse trigger. */
  action?: ReactNode;
  /** Wrap the section in a collapsible Accordion. Defaults to true. */
  collapsible?: boolean;
  count?: number;
  /** Initial expansion state when collapsible. Defaults to true. */
  defaultExpanded?: boolean;
  title: string;
}

export interface SkillSectionProps {
  children?: ReactNode;
  /** The WorkingSidebar row system: section header, tertiary label, hover-revealed action and chevron. */
  compact?: boolean;
  emptyText?: string;
  /**
   * A failed fetch. When set (and there's no data), the body renders a failure +
   * Retry instead of the empty placeholder — a failed scan must not read as
   * "no skills" (ux Read §1.1).
   */
  error?: unknown;
  isEmpty?: boolean;
  isLoading?: boolean;
  /** Retry the failed fetch (SWR `mutate`). */
  onRetry?: () => void;
  /**
   * When provided, wraps content in a header + optional Accordion. Omit to
   * render `children` flat (the caller controls layout entirely).
   */
  sectionHeader?: SkillSectionHeader;
}

const styles = stylex.create({
  count: {
    fontSize: '12px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
  },
  empty: {
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  flatHeader: {
    paddingInline: '4px',
  },
  label: {
    fontSize: '12px',
    fontWeight: 500,
  },
  compactHeader: {
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    height: sidebarRow.sectionHeaderHeight,
    paddingInline: sidebarRow.paddingInline,
  },
  sectionAction: {
    pointerEvents: {
      default: 'none',
      [stylex.when.ancestor(':hover', skillSectionHeaderMarker)]: 'auto',
      [stylex.when.ancestor(':focus-within', skillSectionHeaderMarker)]: 'auto',
    },
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', skillSectionHeaderMarker)]: 1,
      [stylex.when.ancestor(':focus-within', skillSectionHeaderMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
  sectionChevron: {
    display: 'flex',
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', skillSectionHeaderMarker)]: 1,
      [stylex.when.ancestor(':focus-within', skillSectionHeaderMarker)]: 1,
    },
    transition: 'opacity 0.15s, transform 0.15s',
  },
  sectionChevronCollapsed: {
    opacity: 1,
    transform: 'rotate(-90deg)',
  },
  compactLabel: {
    display: 'flex',
    flex: '1',
    gap: '4px',
    alignItems: 'center',

    minWidth: 0,
    height: '100%',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: '4px',

    font: 'inherit',
    fontSize: sidebarRow.labelFontSize,
    fontWeight: sidebarRow.labelFontWeight,
    lineHeight: sidebarRow.textLineHeight,
    color: cssVar.colorTextTertiary,
    textAlign: 'start',

    backgroundColor: 'transparent',
    backgroundImage: 'none',

    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  compactLabelButton: {
    cursor: 'pointer',
  },
  compactTitle: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  compactCount: {
    flexShrink: 0,
    fontWeight: 400,
    fontVariantNumeric: 'tabular-nums',
  },
});

const ITEM_KEY = 'skill-section';

interface HeaderRowProps {
  count?: number;
  title: string;
}

const HeaderRow = memo<HeaderRowProps>(({ count, title }) => (
  <Flexbox horizontal align={'center'} gap={6}>
    <Text className={stylex.props(styles.label).className} type={'secondary'}>
      {title}
    </Text>
    {typeof count === 'number' && count > 0 && <span {...stylex.props(styles.count)}>{count}</span>}
  </Flexbox>
));

HeaderRow.displayName = 'SkillSectionHeaderRow';

interface BodyProps {
  children?: ReactNode;
  compact?: boolean;
  emptyText?: string;
  error?: unknown;
  isEmpty?: boolean;
  isLoading?: boolean;
  onRetry?: () => void;
}

const CompactBody = memo<Omit<BodyProps, 'compact'>>(
  ({ children, emptyText, error, isEmpty, isLoading, onRetry }) => {
    if (error && isEmpty) {
      return (
        <Flexbox paddingBlock={4} paddingInline={4}>
          <AsyncError align={'start'} error={error} variant={'inline'} onRetry={onRetry} />
        </Flexbox>
      );
    }
    if (isLoading) return <SkeletonList compact rows={3} />;
    if (isEmpty) {
      return (
        <Center paddingBlock={24}>
          <Empty description={emptyText} icon={SkillsIcon} />
        </Center>
      );
    }
    return <>{children}</>;
  },
);

CompactBody.displayName = 'SkillSectionCompactBody';

const Body = memo<BodyProps>(
  ({ children, compact, emptyText, error, isEmpty, isLoading, onRetry }) => {
    if (compact)
      return (
        <CompactBody
          emptyText={emptyText}
          error={error}
          isEmpty={isEmpty}
          isLoading={isLoading}
          onRetry={onRetry}
        >
          {children}
        </CompactBody>
      );
    // Error before empty: a failed scan gets its own state, never a "no skills".
    if (error && isEmpty) {
      return (
        <Flexbox paddingBlock={4} paddingInline={4}>
          <AsyncError error={error} variant={'inline'} onRetry={onRetry} />
        </Flexbox>
      );
    }
    if (isLoading) {
      return <SkeletonList rows={3} />;
    }
    if (isEmpty) {
      return (
        <Center paddingBlock={8}>
          <Text className={stylex.props(styles.empty).className}>{emptyText}</Text>
        </Center>
      );
    }
    return <>{children}</>;
  },
);

Body.displayName = 'SkillSectionBody';

const SkillSection = memo<SkillSectionProps>(
  ({ children, compact, emptyText, error, isEmpty, isLoading, onRetry, sectionHeader }) => {
    // Hook always runs regardless of whether sectionHeader is provided.
    const [expanded, setExpanded] = useState(sectionHeader?.defaultExpanded ?? true);

    const body = (
      <Body
        compact={compact}
        emptyText={emptyText}
        error={error}
        isEmpty={isEmpty}
        isLoading={isLoading}
        onRetry={onRetry}
      >
        {children}
      </Body>
    );

    if (!sectionHeader) return body;

    const { action, collapsible = true, count, title } = sectionHeader;

    if (compact) {
      const label = (
        <>
          <span {...stylex.props(styles.compactTitle)}>{title}</span>
          {typeof count === 'number' && count > 0 && (
            <span {...stylex.props(styles.compactCount)}>{count}</span>
          )}
        </>
      );
      return (
        <Flexbox gap={1}>
          <div {...stylex.props(skillSectionHeaderMarker, styles.compactHeader)}>
            {collapsible ? (
              <button
                aria-expanded={expanded}
                {...stylex.props(styles.compactLabel, styles.compactLabelButton)}
                type={'button'}
                onClick={() => setExpanded((value) => !value)}
              >
                {label}
                <span
                  {...stylex.props(
                    styles.sectionChevron,
                    !expanded && styles.sectionChevronCollapsed,
                  )}
                >
                  <Icon icon={ChevronDownIcon} />
                </span>
              </button>
            ) : (
              <div {...stylex.props(styles.compactLabel)}>{label}</div>
            )}
            {action && <div {...stylex.props(styles.sectionAction)}>{action}</div>}
          </div>
          {(!collapsible || expanded) && body}
        </Flexbox>
      );
    }

    if (!collapsible) {
      return (
        <Flexbox gap={4}>
          <Flexbox
            horizontal
            align="center"
            className={stylex.props(styles.flatHeader).className}
            justify="space-between"
          >
            <HeaderRow count={count} title={title} />
            {action}
          </Flexbox>
          {body}
        </Flexbox>
      );
    }

    return (
      <Accordion
        gap={4}
        indicatorPlacement="inline"
        styles={{ trigger: { paddingBlock: 2, paddingInline: 4 } }}
        value={expanded ? [ITEM_KEY] : []}
        items={[
          {
            action,
            alwaysShowAction: true,
            key: ITEM_KEY,
            title: <HeaderRow count={count} title={title} />,
            children: body,
          },
        ]}
        onValueChange={(keys) => setExpanded(keys.length > 0)}
      />
    );
  },
);

SkillSection.displayName = 'SkillSection';

export default SkillSection;
