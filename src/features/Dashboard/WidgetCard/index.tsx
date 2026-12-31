'use client';

import type { WidgetView } from '@lobechat/types';
import { Center, Flexbox, Icon, Spin, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import type { StyleXStyles } from '@stylexjs/stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { CircleDashedIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { DashboardTrendSeries, DashboardWidgetItem } from '@/services/dashboard';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { ErrorLine } from '../ErrorLine';
import { getWidgetCardBody, getWidgetHealth, getWidgetUpdatedAt } from '../utils/widgetHealth';
import HealthDot from './HealthDot';
import { widgetCardMarker } from './markers.stylex';
import StatusBadges from './StatusBadges';
import WidgetOutputView from './views';
import { createLayoutScope, resolveSurface, WIDGET_SURFACE_STYLES } from './views/LayoutView';

const styles = stylex.create({
  actions: {
    flex: 'none',
    opacity: {
      'default': 0,
      ':focus-within': 1,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', widgetCardMarker)]: 1,
    },
    transition: `opacity ${cssVar.motionDurationMid}`,
  },
  /** `data-widget-running`: a run in flight keeps the actions (the spinning refresh) visible. */
  actionsRunning: {
    opacity: 1,
  },
  body: {
    /* Views size their headline to the card (cqi / cqh) and drop details when it is short. */
    containerType: 'size',
    overflow: 'hidden',
    flex: '1',
    minHeight: 0,
  },
  bodyScrollable: {
    /* Rows past the card height scroll inside the card instead of being clipped. */
    overflowY: 'auto',
    overscrollBehavior: 'contain',
  },
  card: {
    overflow: 'hidden',
    height: '100%',
    paddingBlockStart: '14px',
    paddingBlockEnd: '12px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: { 'default': null, ':hover': cssVar.boxShadowTertiary },
    transition: `border-color ${cssVar.motionDurationMid}, box-shadow ${cssVar.motionDurationMid}`,
  },
  clickable: {
    cursor: 'pointer',
  },
  failedOutput: {
    opacity: 0.6,
  },
  footer: {
    flex: 'none',
    minWidth: 0,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  header: {
    flex: 'none',
    minHeight: '24px',
  },
  title: {
    flex: '1',
    minWidth: 0,
  },
});

export interface WidgetCardProps {
  /** Header actions (refresh, menu) — a slot so read-only hosts mount none. */
  actions?: ReactNode;
  /** Leading header node, e.g. a drag handle while editing a board layout. */
  handle?: ReactNode;
  /** Open the drill-down. The card is not clickable without it. */
  onOpen?: () => void;
  /** A manual refresh of this widget is in flight from this client. */
  runningLocally?: boolean;
  /** Replaces the plain title, e.g. an inline input while editing a board. */
  title?: ReactNode;
  /** Long-term trend from `metric_points`, when the host loaded it. */
  trend?: DashboardTrendSeries[];
  view?: WidgetView | null;
  widget: DashboardWidgetItem;
  /** Restyles the card's root, merged last. */
  xstyle?: StyleXStyles;
}

/**
 * One widget on a board: its latest successful output, how fresh it is, and
 * whether the last attempt worked.
 *
 * A failed run never blanks the card or turns the value into 0 — the last
 * good output stays, dimmed, under a failed badge. With no good output at all
 * the card says so instead of rendering an empty value.
 */
const WidgetCard = memo<WidgetCardProps>(
  ({ widget, trend, view, actions, handle, onOpen, runningLocally, title, xstyle }) => {
    const { t } = useTranslation('dashboard');
    const health = getWidgetHealth(widget, { runningLocally });
    const updatedAt = getWidgetUpdatedAt(widget);
    const output = widget.latestOutput;
    const bodyState = getWidgetCardBody(health);
    // The running badge would repeat the spinning refresh button and the pulsing dot.
    const badges = health.badges.filter((badge) => badge !== 'running');

    // Lists and tables are the only outputs taller than their card; the rest size to it.
    const scrollable =
      bodyState === 'output' &&
      !view?.html &&
      !view?.layout &&
      (output?.type === 'list' || output?.type === 'table');
    // A layout may paint the whole card; header and footer then follow its text color.
    const surface =
      !view?.html && view?.layout && output
        ? WIDGET_SURFACE_STYLES[resolveSurface(view.surface, createLayoutScope(output))]
        : undefined;

    let body: ReactNode;
    if (bodyState === 'output' && output) {
      body = (
        <div {...sx(health.failed && styles.failedOutput, { height: '100%' })}>
          <WidgetOutputView output={output} trend={trend} view={view} />
        </div>
      );
    } else if (bodyState === 'firstRun') {
      body = (
        <Center gap={8} height={'100%'}>
          <Spin size={'small'} />
          <Text fontSize={12} type={'secondary'}>
            {t('widget.state.firstRun')}
          </Text>
        </Center>
      );
    } else if (bodyState === 'failedNoOutput') {
      body = (
        <Center data-widget-state={'failed-no-output'} height={'100%'} padding={8}>
          <ErrorLine detail={health.error?.message} summary={t('widget.state.failedNoOutput')} />
        </Center>
      );
    } else {
      body = (
        <Center gap={6} height={'100%'} padding={8}>
          <Icon color={cssVar.colorTextQuaternary} icon={CircleDashedIcon} size={ICON_SIZE.xl} />
          <Text fontSize={12} type={'secondary'}>
            {t(`widget.state.${bodyState === 'unpublished' ? 'unpublished' : 'noRun'}`)}
          </Text>
        </Center>
      );
    }

    return (
      <Flexbox
        data-widget-id={widget.id}
        data-widget-running={health.running}
        data-widget-surface={surface ? 'custom' : undefined}
        gap={10}
        onClick={onOpen}
        {...sx(styles.card, widgetCardMarker, onOpen && styles.clickable, xstyle, surface)}
      >
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.header).className}
          gap={6}
        >
          {handle}
          {title ?? (
            <Text
              ellipsis
              className={stylex.props(styles.title).className}
              style={surface && { color: 'inherit' }}
              title={widget.title}
              weight={500}
            >
              {widget.title}
            </Text>
          )}
          <StatusBadges badges={badges} health={health} />
          {actions && (
            // Header actions must not open the drill-down.
            <Flexbox
              data-widget-actions
              horizontal
              gap={2}
              className={
                stylex.props(styles.actions, health.running && styles.actionsRunning).className
              }
              onClick={(event) => event.stopPropagation()}
            >
              {actions}
            </Flexbox>
          )}
        </Flexbox>
        <div {...stylex.props(styles.body, scrollable && styles.bodyScrollable)}>{body}</div>
        {updatedAt && (
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.footer).className}
            gap={6}
            style={surface && { color: 'inherit', opacity: 0.72 }}
          >
            <HealthDot health={health} />
            <Tooltip title={dayjs(updatedAt).format('YYYY-MM-DD HH:mm:ss')}>
              <span data-widget-updated>
                {output
                  ? t('widget.updatedAt', { time: dayjs(updatedAt).fromNow() })
                  : t('widget.lastAttemptAt', { time: dayjs(updatedAt).fromNow() })}
              </span>
            </Tooltip>
          </Flexbox>
        )}
      </Flexbox>
    );
  },
);

WidgetCard.displayName = 'DashboardWidgetCard';

export default WidgetCard;
