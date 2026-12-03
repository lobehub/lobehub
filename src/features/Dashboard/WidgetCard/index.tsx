'use client';

import type { WidgetView } from '@lobechat/types';
import {
  Center,
  createStaticStyles,
  cssVar,
  cx,
  Flexbox,
  Icon,
  Spin,
  Text,
  Tooltip,
} from '@lobehub/ui';
import dayjs from 'dayjs';
import { CircleDashedIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import type { DashboardTrendSeries, DashboardWidgetItem } from '@/services/dashboard';
import { densityVars } from '@/styles/densityVars';

import { ErrorLine } from '../ErrorLine';
import { getWidgetCardBody, getWidgetHealth, getWidgetUpdatedAt } from '../utils/widgetHealth';
import HealthDot from './HealthDot';
import StatusBadges from './StatusBadges';
import WidgetOutputView from './views';
import { createLayoutScope, resolveSurface, WIDGET_SURFACE_STYLES } from './views/LayoutView';

const styles = createStaticStyles(({ css }) => ({
  actions: css`
    flex: none;
    opacity: 0;
    transition: opacity ${cssVar.motionDurationMid};

    &:focus-within {
      opacity: 1;
    }

    @media (hover: none) {
      opacity: 1;
    }
  `,
  body: css`
    /* Views size their headline to the card (cqi / cqh) and drop details when it is short. */
    container-type: size;
    overflow: hidden;
    flex: 1;
    min-height: 0;
  `,
  bodyScrollable: css`
    /* Rows past the card height scroll inside the card instead of being clipped. */
    overflow-y: auto;
    overscroll-behavior: contain;
  `,
  card: css`
    overflow: hidden;

    height: 100%;
    padding-block: 14px 12px;
    padding-inline: ${densityVars.cardPadding};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};

    transition:
      border-color ${cssVar.motionDurationMid},
      box-shadow ${cssVar.motionDurationMid};

    &:hover {
      border-color: ${cssVar.colorBorder};
      box-shadow: ${cssVar.boxShadowTertiary};
    }

    &:hover [data-widget-actions],
    &[data-widget-running='true'] [data-widget-actions] {
      opacity: 1;
    }
  `,
  clickable: css`
    cursor: pointer;
  `,
  failedOutput: css`
    opacity: 0.6;
  `,
  footer: css`
    flex: none;
    min-width: 0;
    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
  `,
  header: css`
    flex: none;
    min-height: 24px;
  `,
  title: css`
    flex: 1;
    min-width: 0;
  `,
}));

export interface WidgetCardProps {
  /** Header actions (refresh, menu) — a slot so read-only hosts mount none. */
  actions?: ReactNode;
  className?: string;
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
  ({ widget, trend, view, actions, handle, onOpen, runningLocally, className, title }) => {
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
        <div className={cx(health.failed && styles.failedOutput)} style={{ height: '100%' }}>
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
        className={cx(styles.card, onOpen && styles.clickable, className)}
        data-widget-id={widget.id}
        data-widget-running={health.running}
        data-widget-surface={surface ? 'custom' : undefined}
        gap={10}
        style={surface}
        onClick={onOpen}
      >
        <Flexbox horizontal align={'center'} className={styles.header} gap={6}>
          {handle}
          {title ?? (
            <Text
              ellipsis
              className={styles.title}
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
              className={styles.actions}
              gap={2}
              onClick={(event) => event.stopPropagation()}
            >
              {actions}
            </Flexbox>
          )}
        </Flexbox>
        <div className={cx(styles.body, scrollable && styles.bodyScrollable)}>{body}</div>
        {updatedAt && (
          <Flexbox
            horizontal
            align={'center'}
            className={styles.footer}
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
