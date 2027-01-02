import { Flexbox, Icon, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';

import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import CountBadge from '../CountBadge';
import { homeType } from '../homeType';
import { railCardHeadingMarker } from './markers.stylex';

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  // Frosted, not opaque: the agent standing behind the first card reads through
  // the pane as a soft silhouette instead of being clipped away.
  card: {
    paddingBlock: { default: '14px', [COMPACT]: '10px' },
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: { default: '16px', [COMPACT]: '12px' },

    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 72%, transparent)`,
    backgroundImage: 'none',
    backdropFilter: 'saturate(150%) blur(12px)',
  },
  chevron: {
    color: {
      default: null,
      [stylex.when.ancestor(':hover', railCardHeadingMarker)]: cssVar.colorTextSecondary,
    },
  },
  // The whole heading is the hit target, not just the chevron — a 14px glyph is
  // a poor thing to ask someone to aim at, and the label is already there.
  heading: {
    cursor: 'pointer',

    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',

    textAlign: 'start',

    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
});

interface RailCardProps {
  action?: ReactNode;
  children: ReactNode;
  /**
   * Folds the body away, leaving the title row. Only rendered as a control when
   * `onCollapsedChange` is supplied — a card nobody can re-open must not fold.
   */
  collapsed?: boolean;
  count?: number;
  /**
   * The rows on screen are the local copy and a refresh is in flight: a small
   * spinner beside the count, so the user knows newer data may still arrive.
   */
  loading?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
  title?: ReactNode;
}

const RailCard = memo<RailCardProps>(
  ({ action, children, collapsed = false, count, loading, onCollapsedChange, title }) => {
    const { contentGap } = useDensityTokens();

    const heading = (
      <Flexbox horizontal align={'center'} gap={6} style={{ fontSize: 12, minWidth: 0 }}>
        <Text ellipsis className={stylex.props(homeType.sectionLabel).className}>
          {title}
        </Text>
        {count !== undefined && <CountBadge count={count} />}
        {loading && <Spin size="small" variant="network" />}
        {onCollapsedChange && (
          <Icon
            className={stylex.props(styles.chevron).className}
            color={cssVar.colorTextQuaternary}
            icon={collapsed ? ChevronRightIcon : ChevronDownIcon}
          />
        )}
      </Flexbox>
    );

    return (
      <Flexbox
        className={stylex.props(styles.card).className}
        data-testid={'home-rail-card'}
        gap={contentGap}
      >
        {title && (
          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            {onCollapsedChange ? (
              <button
                aria-expanded={!collapsed}
                data-testid={'home-rail-card-toggle'}
                {...stylex.props(styles.heading, railCardHeadingMarker)}
                type={'button'}
                onClick={() => onCollapsedChange(!collapsed)}
              >
                {heading}
              </button>
            ) : (
              heading
            )}
            {action && (
              <Flexbox horizontal align={'center'} flex={'none'} gap={2}>
                {action}
              </Flexbox>
            )}
          </Flexbox>
        )}
        {!collapsed && children}
      </Flexbox>
    );
  },
);

export default RailCard;
