'use client';

import type { QuotaLimitReading } from '@lobechat/heterogeneous-agents/quota';
import { projectWindows } from '@lobechat/heterogeneous-agents/quota';
import {
  ActionIcon,
  createModal,
  Flexbox,
  Icon,
  type ModalInstance,
  Segmented,
  Skeleton,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import type { TFunction } from 'i18next';
import { t as i18nT } from 'i18next';
import { BanIcon, ChevronLeftIcon, ChevronRightIcon, InfoIcon, RotateCcwIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import {
  buildBurnSeries,
  buildDailyBurn,
  buildDailyHeatLevels,
  buildDailySpend,
  buildMonthGrid,
  buildSessionGrid,
  buildWindowStats,
  currentWindow,
  dayKeyOf,
  type DaySpend,
  discoverSessionBuckets,
  formatCost,
  formatTokens,
  isCalendarMonthAvailable,
  projectBurnout,
  type QuotaSeriesKey,
  type QuotaWindowSpan,
  seriesId,
  SESSION_SERIES,
  shouldShowHeatDot,
  spendInWindow,
  trackedCostOf,
  type UsageTurn,
  utilizationStatusOf,
  windowSeriesIdOf,
  type WindowStat,
} from './quotaCalendarModel';
import { useQuotaCalendarHistory } from './useQuotaCalendarHistory';

const styles = stylex.create({
  calendarGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
    gap: '4px',
  },
  /**
   * Windows on the left, the month calendar on the right. Both are 7-column
   * grids, so they get an even split — narrower than this and the day cells
   * clip their cost badge.
   */
  layout: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) minmax(0, 1fr)',
      /* Nothing to pair the calendar with, so let it take the whole width. */
      ':is([data-single="true"])': 'minmax(0, 1fr)',
      '@container quota-calendar (width < 900px)': 'minmax(0, 1fr)',
    },
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'start',
  },
  root: {
    containerName: 'quota-calendar',
    containerType: 'inline-size',
  },
  chartFrame: {
    padding: '4px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  /** The lead number of a day cell: what the day cost. */
  cost: {
    overflow: 'hidden',

    fontSize: '12px',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '16px',
    textOverflow: 'ellipsis',

    /* "at least $404" must stay one line — a wrap pushes it out of the cell. */
    whiteSpace: 'nowrap',
  },
  /**
   * The cell is the only surface here — no panel behind it — so it carries a
   * fill of its own. Intensity stays on the corner dot, not on this tint.
   */
  dayCell: {
    position: 'relative',

    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',

    height: '58px',
    paddingBlock: '4px',
    paddingInline: '6px',
    borderRadius: cssVar.borderRadius,

    fontSize: '12px',
    /* Rate limited: the provider refused work that day — an error state, not heat. */
    color: { 'default': null, ':is([data-rate-limited="true"])': cssVar.colorErrorText },

    opacity: { 'default': null, ':is([data-in-month="false"])': 0.35 },
    backgroundColor: {
      'default': cssVar.colorFillQuaternary,
      ':is([data-rate-limited="true"])': cssVar.colorErrorBg,
    },
    backgroundImage: 'none',
    /* Today is a marker, not an alarm — the lightest ring that still reads. */
    boxShadow: {
      'default': null,
      ':is([data-today="true"])': `inset 0 0 0 1px ${cssVar.colorPrimaryBorder}`,
    },
  },
  /* The date labels the cell; the number below it carries the information. */
  dayNumber: {
    color: cssVar.colorTextSecondary,
  },
  /* A refused day states itself in one colour, date and volume included. */
  inheritColor: {
    color: 'inherit',
  },
  dayFooter: {
    display: 'flex',
    gap: '4px',
    alignItems: 'flex-end',
    justifyContent: 'space-between',

    minHeight: '14px',
  },
  heatDot: {
    position: { 'default': 'absolute', ':is([data-legend="true"])': 'relative' },
    insetBlockStart: { 'default': '6px', ':is([data-legend="true"])': 'auto' },
    insetInlineEnd: { 'default': '6px', ':is([data-legend="true"])': 'auto' },
    flex: { 'default': null, ':is([data-legend="true"])': 'none' },

    width: {
      'default': '4px',
      ':is([data-heat="2"])': '6px',
      ':is([data-heat="3"])': '8px',
      ':is([data-heat="4"])': '10px',
    },
    height: {
      'default': '4px',
      ':is([data-heat="2"])': '6px',
      ':is([data-heat="3"])': '8px',
      ':is([data-heat="4"])': '10px',
    },
    borderRadius: '50%',

    opacity: {
      'default': 0.45,
      ':is([data-heat="2"])': 0.65,
      ':is([data-heat="3"])': 0.82,
      ':is([data-heat="4"])': 1,
    },
    backgroundColor: cssVar.colorSuccess,
    backgroundImage: 'none',
  },
  legendSwatch: {
    width: '10px',
    height: '10px',
    borderRadius: '3px',
    backgroundColor: {
      'default': cssVar.colorFillQuaternary,
      ':is([data-rate-limited="true"])': cssVar.colorErrorBg,
    },
    backgroundImage: 'none',
  },
  capacityRing: {
    position: 'relative',

    display: 'grid',
    flex: 'none',
    placeItems: 'center',

    width: '54px',
    height: '54px',

    color: {
      'default': cssVar.colorSuccess,
      ':is([data-status="warning"])': cssVar.colorWarning,
      ':is([data-status="error"])': cssVar.colorError,
    },
  },
  capacityRingLabel: {
    position: 'absolute',

    fontSize: '13px',
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    color: 'currentcolor',
  },
  capacityRingSvg: {
    transform: 'rotate(-90deg)',
    display: 'block',
    width: '100%',
    height: '100%',
  },
  statusExhausted: {
    fontSize: '12px',
    color: cssVar.colorErrorText,
  },
  /* A forecast is a warning, not a failure — the quota has not run out yet. */
  statusForecast: {
    fontSize: '12px',
    color: cssVar.colorWarningText,
  },
  statusSafe: {
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  /** Backs up the cost with the volume behind it. */
  tokens: {
    fontSize: '10px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: '14px',
    color: cssVar.colorTextTertiary,
    whiteSpace: 'nowrap',
  },
  capacityFill: {
    height: '100%',
    borderRadius: 'inherit',
    backgroundColor: {
      'default': cssVar.colorSuccess,
      ':is([data-status="warning"])': cssVar.colorWarning,
      ':is([data-status="error"])': cssVar.colorError,
    },
    backgroundImage: 'none',
  },
  capacityTrack: {
    overflow: 'hidden',

    width: '100%',
    height: '5px',
    borderRadius: '999px',

    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  windowCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: '3px',

    minWidth: 0,
    height: '38px',
    padding: '4px',
    borderRadius: cssVar.borderRadiusSM,

    fontSize: '10px',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.2,
    color: {
      'default': cssVar.colorTextSecondary,
      ':is([data-rate-limited="true"])': cssVar.colorErrorText,
    },

    /* "09:42 100%" is one unit — wrapping it splits the percentage in half. */
    whiteSpace: 'nowrap',

    backgroundColor: {
      'default': cssVar.colorFillQuaternary,
      ':is([data-rate-limited="true"])': cssVar.colorErrorBg,
    },
    backgroundImage: 'none',
  },
  windowGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
    gap: '4px',
  },
  /**
   * One line per window — the row is a scannable comparison, not a card. Six
   * filled rows running would read as a block of surfaces, so the rows are
   * separated by rules instead. The rule is translucent: it sits straight on the
   * modal surface, and in dark mode the solid secondary border is that surface's
   * exact colour.
   */
  windowListRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1.1fr) minmax(110px, 1fr) minmax(0, 1fr)',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',

    minHeight: '30px',
    paddingBlock: '5px',
    paddingInline: '2px',

    borderBlockEndWidth: { 'default': null, ':not(:last-child)': '1px' },
    borderBlockEndStyle: { 'default': null, ':not(:last-child)': 'solid' },
    borderBlockEndColor: { 'default': null, ':not(:last-child)': cssVar.colorSplit },
  },
  weekday: {
    fontSize: '11px',
    color: cssVar.colorTextQuaternary,
    textAlign: 'center',
  },
});

const burnStatusStyle = (exhausted: boolean, willExhaust: boolean) => {
  if (exhausted) return styles.statusExhausted;
  if (willExhaust) return styles.statusForecast;
  return styles.statusSafe;
};

const toMs = (value: Date | number | string | null | undefined): number | null =>
  value == null ? null : new Date(value).getTime();

interface NormalizedWindow extends QuotaWindowSpan {
  seriesId: string;
}

interface WindowLike {
  limitType: string;
  peakUtilization: number;
  rateLimitedAt: Date | number | string | null;
  resetsAt: Date | number | string;
  scopeKey: string;
  windowStartAt: Date | number | string;
}

const normalizeWindows = (rows: WindowLike[]): NormalizedWindow[] =>
  rows.map((row) => ({
    peakUtilization: row.peakUtilization,
    rateLimitedAt: toMs(row.rateLimitedAt),
    resetsAt: toMs(row.resetsAt)!,
    seriesId: windowSeriesIdOf(row.limitType, row.scopeKey),
    windowStartAt: toMs(row.windowStartAt)!,
  }));

const CHART_W = 640;
const CHART_H = 120;
const RING_RADIUS = 22;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const xOf = (time: number, window: QuotaWindowSpan) =>
  ((time - window.windowStartAt) / (window.resetsAt - window.windowStartAt)) * CHART_W;
const yOf = (utilization: number) => CHART_H * (1 - utilization / 100);

const formatTrackedCost = (
  spend: Pick<DaySpend, 'cost' | 'hasUnpricedTurn'>,
  t: TFunction<'chat'>,
  /**
   * A day cell is one seventh of the panel: "at least $836" does not fit it as
   * the lead number, so the cell wears the bound as a suffix and keeps every
   * amount starting on the `$`.
   */
  compact = false,
) => {
  const trackedCost = trackedCostOf(spend);
  if (trackedCost.kind === 'unknown') return t('heteroAgent.claudeQuota.calendar.unpricedCost');
  if (trackedCost.kind === 'lower-bound')
    return t(
      compact
        ? 'heteroAgent.claudeQuota.calendar.partialCostCompact'
        : 'heteroAgent.claudeQuota.calendar.partialCost',
      { cost: formatCost(trackedCost.cost) },
    );
  return formatCost(trackedCost.cost);
};

/**
 * Burn-down curve for one window: actual utilization against the even-pace
 * diagonal, extended by a dashed projection at the current pace, plus what the
 * window actually cost in tokens and dollars.
 */
const BurnChart = memo<{
  now: number;
  readings: QuotaLimitReading[];
  series: QuotaSeriesKey;
  turns: UsageTurn[];
  window: QuotaWindowSpan;
}>(({ now, readings, series, turns, window }) => {
  const { t } = useTranslation('chat');

  const points = useMemo(
    () => buildBurnSeries(readings, series, window),
    [readings, series, window],
  );
  const isLive = window.resetsAt > now;
  const projection = useMemo(() => projectBurnout(points, window), [points, window]);
  const spend = useMemo(() => spendInWindow(turns, window), [turns, window]);

  const last = points.at(-1)!;
  const polyline = points.map((p) => `${xOf(p.time, window)},${yOf(p.utilization)}`).join(' ');
  const area = `M0,${CHART_H} L${polyline.replaceAll(' ', ' L')} L${xOf(last.time, window)},${CHART_H} Z`;

  const projectionEnd =
    projection.kind === 'exhaust'
      ? { time: projection.exhaustAt, utilization: 100 }
      : projection.kind === 'safe'
        ? { time: window.resetsAt, utilization: projection.projectedEndUtilization }
        : null;
  const willExhaust = projection.kind === 'exhaust';
  const exhausted = projection.kind === 'exhausted';
  const timeFormat = series.type === 'session' ? 'HH:mm' : 'M/D HH:mm';

  const statusText = !isLive
    ? t('heteroAgent.claudeQuota.calendar.pastWindow')
    : exhausted
      ? t('heteroAgent.claudeQuota.calendar.burnout.exhausted', {
          time: dayjs(window.resetsAt).format(timeFormat),
        })
      : willExhaust
        ? t('heteroAgent.claudeQuota.calendar.burnout.willExhaust', {
            time: dayjs(projection.exhaustAt).format(timeFormat),
          })
        : t('heteroAgent.claudeQuota.calendar.burnout.safe', {
            percent: Math.round(projection.projectedEndUtilization),
          });

  return (
    <Flexbox gap={8}>
      <Flexbox horizontal align={'flex-end'} gap={12} justify={'space-between'}>
        <Flexbox horizontal align={'center'} gap={10}>
          <CapacityRing utilization={last.utilization} />
          <Flexbox gap={2}>
            <Text style={{ fontSize: 12 }} type={'secondary'}>
              {t('heteroAgent.claudeQuota.calendar.usedOfWindow')}
            </Text>
            <Text style={{ fontSize: 12 }} type={'secondary'}>
              {spend.tokens > 0
                ? t('heteroAgent.claudeQuota.calendar.windowSpend', {
                    // One convention for every amount on this surface; the
                    // spelled-out bound lives in the tooltips.
                    cost: formatTrackedCost(spend, t, true),
                    tokens: formatTokens(spend.tokens),
                  })
                : t('heteroAgent.claudeQuota.calendar.noLedgerSpend')}
            </Text>
          </Flexbox>
        </Flexbox>
        <span {...stylex.props(burnStatusStyle(exhausted, willExhaust))}>{statusText}</span>
      </Flexbox>

      <div {...stylex.props(styles.chartFrame)}>
        <svg
          height={CHART_H}
          preserveAspectRatio={'none'}
          style={{ display: 'block' }}
          viewBox={`0 0 ${CHART_W} ${CHART_H}`}
          width={'100%'}
        >
          {[25, 50, 75].map((u) => (
            <line
              key={u}
              stroke={cssVar.colorBorderSecondary}
              strokeWidth={1}
              x1={0}
              x2={CHART_W}
              y1={yOf(u)}
              y2={yOf(u)}
            />
          ))}
          {/* even pace: exactly exhausting the window at its reset */}
          <line
            stroke={cssVar.colorTextQuaternary}
            strokeDasharray={'4 4'}
            strokeWidth={1}
            x1={0}
            x2={CHART_W}
            y1={CHART_H}
            y2={0}
          />
          <path d={area} fill={cssVar.colorSuccess} opacity={0.12} />
          <polyline fill={'none'} points={polyline} stroke={cssVar.colorSuccess} strokeWidth={2} />
          {isLive && projectionEnd && (
            <line
              stroke={willExhaust ? cssVar.colorWarning : cssVar.colorTextTertiary}
              strokeDasharray={'4 4'}
              strokeWidth={1.5}
              x1={xOf(last.time, window)}
              x2={xOf(projectionEnd.time, window)}
              y1={yOf(last.utilization)}
              y2={yOf(projectionEnd.utilization)}
            />
          )}
          {isLive && willExhaust && (
            <circle
              cx={xOf(projection.exhaustAt, window)}
              cy={yOf(100)}
              fill={cssVar.colorWarning}
              r={3.5}
            />
          )}
          <circle
            cx={xOf(last.time, window)}
            cy={yOf(last.utilization)}
            fill={cssVar.colorSuccess}
            r={3.5}
          />
        </svg>
      </div>

      <Flexbox horizontal align={'center'} justify={'space-between'}>
        <Text style={{ fontSize: 11 }} type={'secondary'}>
          {dayjs(window.windowStartAt).format(timeFormat)}
        </Text>
        <Text style={{ color: cssVar.colorTextQuaternary, fontSize: 11 }}>
          {t('heteroAgent.claudeQuota.calendar.pace')}
        </Text>
        <Text style={{ fontSize: 11 }} type={'secondary'}>
          {dayjs(window.resetsAt).format(timeFormat)}
        </Text>
      </Flexbox>
    </Flexbox>
  );
});

BurnChart.displayName = 'BurnChart';

const CapacityRing = memo<{ utilization: number }>(({ utilization }) => {
  const value = Math.min(100, Math.max(0, utilization));

  return (
    <div
      aria-label={`${Math.round(utilization)}%`}
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={Math.round(utilization)}
      role={'meter'}
      {...stylex.props(styles.capacityRing)}
      data-status={utilizationStatusOf(utilization)}
    >
      <svg {...stylex.props(styles.capacityRingSvg)} viewBox={'0 0 54 54'}>
        <circle
          cx={27}
          cy={27}
          fill={'none'}
          r={RING_RADIUS}
          stroke={cssVar.colorFillSecondary}
          strokeWidth={5}
        />
        <circle
          cx={27}
          cy={27}
          fill={'none'}
          r={RING_RADIUS}
          stroke={'currentColor'}
          strokeDasharray={RING_CIRCUMFERENCE}
          strokeDashoffset={RING_CIRCUMFERENCE * (1 - value / 100)}
          strokeLinecap={'round'}
          strokeWidth={5}
        />
      </svg>
      <span {...stylex.props(styles.capacityRingLabel)}>{Math.round(utilization)}%</span>
    </div>
  );
});

CapacityRing.displayName = 'CapacityRing';

const CapacityMeter = memo<{ utilization: number }>(({ utilization }) => (
  <div
    aria-label={`${Math.round(utilization)}%`}
    aria-valuemax={100}
    aria-valuemin={0}
    aria-valuenow={Math.round(utilization)}
    role={'meter'}
    {...stylex.props(styles.capacityTrack)}
  >
    <div
      data-status={utilizationStatusOf(utilization)}
      {...sx(styles.capacityFill, {
        width: `${Math.min(100, Math.max(0, utilization))}%`,
      })}
    />
  </div>
));

CapacityMeter.displayName = 'CapacityMeter';

const windowTooltip = (stat: WindowStat, t: TFunction<'chat'>) =>
  [
    `${dayjs(stat.windowStartAt).format('M/D HH:mm')} – ${dayjs(stat.resetsAt).format('M/D HH:mm')}`,
    t('heteroAgent.claudeQuota.calendar.windowUtilization', {
      percent: Math.round(stat.peakUtilization),
    }),
    stat.tokens > 0
      ? t('heteroAgent.claudeQuota.calendar.windowSpend', {
          cost: formatTrackedCost(stat, t),
          tokens: formatTokens(stat.tokens),
        })
      : t('heteroAgent.claudeQuota.calendar.noLedgerSpendShort'),
    stat.rateLimitedAt && t('heteroAgent.claudeQuota.calendar.rateLimited'),
  ].filter(Boolean) as string[];

const WindowHistory = memo<{
  series: QuotaSeriesKey;
  stats: WindowStat[];
}>(({ series, stats }) => {
  const { t } = useTranslation('chat');

  if (stats.length === 0) return null;

  if (series.type === 'session') {
    const latestDay = dayjs(Math.max(...stats.map((stat) => stat.windowStartAt)));
    const grid = buildSessionGrid(stats, latestDay);

    return (
      <Flexbox gap={8}>
        <Flexbox horizontal align={'baseline'} justify={'space-between'}>
          <Text strong style={{ fontSize: 13 }}>
            {t('heteroAgent.claudeQuota.calendar.sessionHistory')}
          </Text>
          <Text style={{ fontSize: 11 }} type={'secondary'}>
            {t('heteroAgent.claudeQuota.calendar.sessionHistoryHint')}
          </Text>
        </Flexbox>
        <div {...stylex.props(styles.windowGrid)}>
          {grid.columns.map((column) => (
            <div {...stylex.props(styles.weekday)} key={column.key}>
              {column.date.format('dd M/D')}
            </div>
          ))}
          {Array.from({ length: grid.rowCount }, (_, row) =>
            grid.columns.map((column) => {
              const stat = column.slots[row];
              if (!stat)
                return <div {...stylex.props(styles.windowCell)} key={`${column.key}-${row}`} />;

              const cell = (
                <div
                  data-rate-limited={stat.rateLimitedAt != null}
                  key={`${column.key}-${stat.resetsAt}`}
                  {...stylex.props(styles.windowCell)}
                >
                  <Flexbox
                    horizontal
                    justify={'space-between'}
                    style={{ minWidth: 0, width: '100%' }}
                  >
                    <span>{dayjs(stat.windowStartAt).format('HH:mm')}</span>
                    <strong>{Math.round(stat.peakUtilization)}%</strong>
                  </Flexbox>
                  <CapacityMeter utilization={stat.peakUtilization} />
                </div>
              );

              return (
                <Tooltip
                  key={`${column.key}-${stat.resetsAt}`}
                  title={windowTooltip(stat, t).join(' · ')}
                >
                  {cell}
                </Tooltip>
              );
            }),
          )}
        </div>
      </Flexbox>
    );
  }

  return (
    <Flexbox gap={6}>
      <Flexbox horizontal align={'baseline'} justify={'space-between'}>
        <Text strong style={{ fontSize: 13 }}>
          {t(
            series.type === 'monthly'
              ? 'heteroAgent.claudeQuota.calendar.monthlyHistory'
              : 'heteroAgent.claudeQuota.calendar.weeklyHistory',
          )}
        </Text>
        <Text style={{ fontSize: 11 }} type={'secondary'}>
          {t('heteroAgent.claudeQuota.calendar.weeklyHistoryHint')}
        </Text>
      </Flexbox>
      <Flexbox>
        {stats.map((stat) => (
          <div {...stylex.props(styles.windowListRow)} key={stat.resetsAt}>
            <Flexbox horizontal align={'baseline'} gap={6}>
              <Text style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                {dayjs(stat.windowStartAt).format('M/D')} – {dayjs(stat.resetsAt).format('M/D')}
              </Text>
              {/* Only the live window needs naming; the rest are read as history. */}
              {stat.isLive && (
                <Text style={{ fontSize: 10, whiteSpace: 'nowrap' }} type={'secondary'}>
                  {t('heteroAgent.claudeQuota.calendar.currentWindow')}
                </Text>
              )}
            </Flexbox>
            <Flexbox horizontal align={'center'} gap={8}>
              <Flexbox flex={1} style={{ minWidth: 0 }}>
                <CapacityMeter utilization={stat.peakUtilization} />
              </Flexbox>
              <Text strong style={{ flex: 'none', fontSize: 12, textAlign: 'right', width: 34 }}>
                {Math.round(stat.peakUtilization)}%
              </Text>
            </Flexbox>
            {stat.tokens > 0 ? (
              /* The `+` is the compact bound; hovering spells it out, the way
                 the session grid already explains its own cells. */
              <Tooltip title={windowTooltip(stat, t).join(' · ')}>
                <Text style={{ fontSize: 11, textAlign: 'right' }} type={'secondary'}>
                  {formatTokens(stat.tokens)} · {formatTrackedCost(stat, t, true)}
                </Text>
              </Tooltip>
            ) : (
              <Tooltip title={t('heteroAgent.claudeQuota.calendar.noLedgerSpendHint')}>
                <Flexbox
                  horizontal
                  align={'center'}
                  gap={4}
                  justify={'flex-end'}
                  style={{ fontSize: 11 }}
                >
                  <Icon color={cssVar.colorTextTertiary} icon={InfoIcon} />
                  <Text style={{ fontSize: 11 }} type={'secondary'}>
                    {t('heteroAgent.claudeQuota.calendar.noLedgerSpendShort')}
                  </Text>
                </Flexbox>
              </Tooltip>
            )}
          </div>
        ))}
      </Flexbox>
    </Flexbox>
  );
});

WindowHistory.displayName = 'WindowHistory';

/** Quota providers that persist accounts readable by the calendar. */
export type QuotaCalendarProvider = 'claude-code' | 'codex' | 'kimi-code';

interface QuotaCalendarProps {
  agentId?: string;
  deviceId?: string;
  externalAccountId?: string;
  provider: QuotaCalendarProvider;
}

/** Labels for the monthly series Kimi Code reports; anything else falls back to its raw limitType. */
const MONTHLY_LABEL_KEYS: Record<
  string,
  'heteroAgent.kimiCodeQuota.monthly' | 'heteroAgent.kimiCodeQuota.monthlyCode'
> = {
  month_code: 'heteroAgent.kimiCodeQuota.monthlyCode',
  month_total: 'heteroAgent.kimiCodeQuota.monthly',
};

const QuotaCalendar = memo<QuotaCalendarProps>(
  ({ agentId, deviceId, externalAccountId, provider }) => {
    const { t } = useTranslation('chat');
    const { accountUnavailable, loading, readings, turns, windowRows } = useQuotaCalendarHistory(
      provider,
      externalAccountId,
      agentId || deviceId ? { agentId, deviceId } : undefined,
    );
    const windows = useMemo(() => normalizeWindows(windowRows as WindowLike[]), [windowRows]);
    const [series, setSeries] = useState<QuotaSeriesKey>(SESSION_SERIES);
    const [month, setMonth] = useState(() => dayjs().startOf('month'));
    const now = Date.now();

    // The session window comes first: it is the window an agent actually
    // works inside, and the one that stops a run mid-task. Codex reports one
    // primary bucket per rate-limit scope, so each discovered bucket gets its
    // own series instead of folding into the base session view.
    const seriesOptions = useMemo(() => {
      const sessionBuckets = discoverSessionBuckets(readings).filter(
        (bucket) => bucket.scopeKey !== '',
      );
      const scoped = [
        ...new Set(
          readings
            .filter((r) => r.limitType.startsWith('weekly') && r.scopeKey)
            .map((r) => r.scopeKey),
        ),
      ].sort();
      const monthly = [
        ...new Set(readings.filter((r) => r.limitType.startsWith('month')).map((r) => r.limitType)),
      ].sort();

      return [
        { label: t('heteroAgent.claudeQuota.calendar.sessionWindow'), value: 'session:' },
        ...sessionBuckets.map((bucket) => ({
          label: bucket.limitName ?? bucket.scopeKey,
          value: `session:${bucket.scopeKey}`,
        })),
        { label: t('heteroAgent.quota.weekly'), value: 'weekly:' },
        ...scoped.map((key) => ({
          label: t('heteroAgent.claudeQuota.scopedWeekly', { model: key }),
          value: `weekly:${key}`,
        })),
        ...monthly.map((limitType) => ({
          label: MONTHLY_LABEL_KEYS[limitType] ? t(MONTHLY_LABEL_KEYS[limitType]) : limitType,
          value: `monthly:${limitType}`,
        })),
      ];
    }, [readings, t]);

    const dailySpend = useMemo(() => buildDailySpend(turns), [turns]);
    const dailyBurn = useMemo(() => buildDailyBurn(readings, series), [readings, series]);
    const dailyHeatLevels = useMemo(
      () => buildDailyHeatLevels(dailySpend, dailyBurn),
      [dailyBurn, dailySpend],
    );

    // Re-project the persisted snapshot series so historical windows remain
    // available even when legacy millisecond-jitter rows exhaust getWindows' limit.
    const historicalWindows = useMemo(
      () => [...windows, ...normalizeWindows(projectWindows(readings))],
      [readings, windows],
    );

    const chartWindow = useMemo(() => {
      const live = currentWindow(readings, series, now);
      if (live) return live;
      const past = historicalWindows.filter((w) => w.seriesId === seriesId(series));
      return past.length > 0 ? past.reduce((a, b) => (a.resetsAt > b.resetsAt ? a : b)) : null;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historicalWindows, readings, series]);

    const windowStats = useMemo(() => {
      const history = historicalWindows.filter((window) => window.seriesId === seriesId(series));
      return buildWindowStats(history, chartWindow, turns, now, series.type === 'session' ? 40 : 8);
      // `now` is intentionally captured when the modal opens, matching chartWindow.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historicalWindows, chartWindow, turns, series]);

    // A 5-hour window resets several times a day, so a per-day reset badge would
    // fire on every cell — only the weekly windows get one.
    const resetsByDay = useMemo(() => {
      if (series.type === 'session') return new Map<string, number>();
      const map = new Map<string, number>();
      for (const w of windows) {
        if (w.seriesId !== seriesId(series)) continue;
        map.set(dayKeyOf(w.resetsAt), w.resetsAt);
      }
      if (chartWindow && chartWindow.resetsAt > now) {
        map.set(dayKeyOf(chartWindow.resetsAt), chartWindow.resetsAt);
      }
      return map;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [windows, series, chartWindow]);

    const rateLimitedDays = useMemo(
      () =>
        new Set(
          windows
            .filter((w) => w.seriesId === seriesId(series) && w.rateLimitedAt != null)
            .map((w) => dayKeyOf(w.rateLimitedAt!)),
        ),
      [windows, series],
    );

    const grid = useMemo(() => buildMonthGrid(month), [month]);
    const weekdayLabels = useMemo(
      () =>
        Array.from({ length: 7 }, (_, index) =>
          dayjs()
            .day((index + 1) % 7)
            .format('dd'),
        ),
      [],
    );
    const todayKey = dayKeyOf(now);
    const previousMonth = month.subtract(1, 'month');
    const nextMonth = month.add(1, 'month');

    if (loading)
      return (
        <Flexbox gap={12}>
          <Skeleton height={170} />
          <Skeleton height={320} />
        </Flexbox>
      );

    if (readings.length === 0 && windows.length === 0)
      return (
        <Text style={{ paddingBlock: 24, textAlign: 'center' }} type={'secondary'}>
          {t(
            accountUnavailable
              ? 'heteroAgent.claudeQuota.calendar.accountUnavailable'
              : 'heteroAgent.claudeQuota.calendar.empty',
          )}
        </Text>
      );

    /**
     * A day is read as money first: the cost leads, the token count backs it up.
     * With no priced turn the strongest number left takes the lead instead.
     */
    const dayLabels = (spend: DaySpend | undefined, burn: number) => {
      const cost =
        spend && (spend.cost > 0 || spend.hasUnpricedTurn) ? formatTrackedCost(spend, t, true) : '';
      const tokens = spend && spend.tokens > 0 ? formatTokens(spend.tokens) : '';
      // No ledger row (usage burned outside LobeHub) but the meter still moved.
      const share = !tokens && burn > 0 ? `${Math.round(burn)}%` : '';
      const fallback = tokens || share;
      return cost ? { primary: cost, secondary: fallback } : { primary: fallback, secondary: '' };
    };

    const hasWindowColumn = Boolean(chartWindow) || windowStats.length > 0;

    return (
      <div {...stylex.props(styles.root)}>
        <div {...stylex.props(styles.layout)} data-single={!hasWindowColumn}>
          <Flexbox gap={16}>
            {/* The series switcher heads the window column, so the calendar beside
              it starts at the body top instead of below a full-width control. */}
            <Segmented
              options={seriesOptions}
              size={'small'}
              style={{ alignSelf: 'flex-start' }}
              value={seriesId(series)}
              onChange={(value) => {
                const [type, scopeKey = ''] = String(value).split(':');
                setSeries({
                  scopeKey,
                  type: type === 'session' ? 'session' : type === 'monthly' ? 'monthly' : 'weekly',
                });
              }}
            />

            {chartWindow && (
              <BurnChart
                now={now}
                readings={readings}
                series={series}
                turns={turns}
                window={chartWindow}
              />
            )}

            <WindowHistory series={series} stats={windowStats} />
          </Flexbox>

          <Flexbox gap={8}>
            <Flexbox horizontal align={'center'} gap={4} justify={'space-between'}>
              <Flexbox horizontal align={'baseline'} gap={8}>
                <Text strong style={{ fontSize: 13 }}>
                  {t('heteroAgent.claudeQuota.calendar.monthSpend')}
                </Text>
                <Text style={{ fontSize: 11 }} type={'secondary'}>
                  {month.format('YYYY/MM')}
                </Text>
              </Flexbox>
              <Flexbox horizontal gap={2}>
                <ActionIcon
                  disabled={!isCalendarMonthAvailable(previousMonth, now)}
                  icon={ChevronLeftIcon}
                  size={'small'}
                  onClick={() => setMonth((m) => m.subtract(1, 'month'))}
                />
                <ActionIcon
                  disabled={!isCalendarMonthAvailable(nextMonth, now)}
                  icon={ChevronRightIcon}
                  size={'small'}
                  onClick={() => setMonth((m) => m.add(1, 'month'))}
                />
              </Flexbox>
            </Flexbox>

            <div {...stylex.props(styles.calendarGrid)}>
              {weekdayLabels.map((label) => (
                <div {...stylex.props(styles.weekday)} key={label}>
                  {label}
                </div>
              ))}
              {grid.map((cell) => {
                const spend = dailySpend.get(cell.key);
                const burn = dailyBurn.get(cell.key) ?? 0;
                const resetsAt = resetsByDay.get(cell.key);
                const rateLimited = rateLimitedDays.has(cell.key);
                const heatLevel = dailyHeatLevels.get(cell.key) ?? 0;
                const { primary, secondary } = dayLabels(spend, burn);
                const tooltipParts = [
                  spend &&
                    spend.tokens > 0 &&
                    t('heteroAgent.claudeQuota.calendar.dayTokens', {
                      cost: formatTrackedCost(spend, t),
                      tokens: formatTokens(spend.tokens),
                    }),
                  burn > 0 &&
                    t('heteroAgent.claudeQuota.calendar.dayShare', { percent: Math.round(burn) }),
                  resetsAt &&
                    t('heteroAgent.claudeQuota.calendar.resetAt', {
                      time: dayjs(resetsAt).format('HH:mm'),
                    }),
                  rateLimited && t('heteroAgent.claudeQuota.calendar.rateLimited'),
                ].filter(Boolean) as string[];

                const day = (
                  <div
                    data-in-month={cell.inMonth}
                    data-rate-limited={rateLimited}
                    data-today={cell.key === todayKey}
                    key={cell.key}
                    {...stylex.props(styles.dayCell)}
                  >
                    <span
                      data-day-number
                      {...stylex.props(styles.dayNumber, rateLimited && styles.inheritColor)}
                    >
                      {cell.date.date()}
                    </span>
                    {shouldShowHeatDot(heatLevel, rateLimited) && (
                      <span aria-hidden data-heat={heatLevel} {...stylex.props(styles.heatDot)} />
                    )}
                    <span {...stylex.props(styles.dayFooter)}>
                      <span {...stylex.props(styles.cost)}>{primary}</span>
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 2,
                          fontSize: 12,
                        }}
                      >
                        {rateLimited && <Icon color={cssVar.colorError} icon={BanIcon} />}
                        {resetsAt && (
                          <Icon color={cssVar.colorTextSecondary} icon={RotateCcwIcon} />
                        )}
                      </span>
                    </span>
                    {secondary && (
                      <span
                        data-day-secondary
                        {...stylex.props(styles.tokens, rateLimited && styles.inheritColor)}
                      >
                        {secondary}
                      </span>
                    )}
                  </div>
                );

                return tooltipParts.length > 0 ? (
                  <Tooltip key={cell.key} title={tooltipParts.join(' · ')}>
                    {day}
                  </Tooltip>
                ) : (
                  day
                );
              })}
            </div>

            <Flexbox horizontal align={'center'} gap={12} style={{ fontSize: 11 }} wrap={'wrap'}>
              <Flexbox horizontal align={'center'} gap={4}>
                <Text style={{ fontSize: 11 }} type={'secondary'}>
                  {t('heteroAgent.claudeQuota.calendar.legendLess')}
                </Text>
                {[1, 2, 3, 4].map((level) => (
                  <span
                    data-heat={level}
                    data-legend={'true'}
                    key={level}
                    {...stylex.props(styles.heatDot)}
                  />
                ))}
                <Text style={{ fontSize: 11 }} type={'secondary'}>
                  {t('heteroAgent.claudeQuota.calendar.legendMore')}
                </Text>
              </Flexbox>
              <Flexbox horizontal align={'center'} gap={4} style={{ fontSize: 11 }}>
                <span data-rate-limited={'true'} {...stylex.props(styles.legendSwatch)} />
                <Icon color={cssVar.colorError} icon={BanIcon} />
                <Text style={{ fontSize: 11 }} type={'secondary'}>
                  {t('heteroAgent.claudeQuota.calendar.rateLimited')}
                </Text>
              </Flexbox>
              {series.type !== 'session' && (
                <Flexbox horizontal align={'center'} gap={4} style={{ fontSize: 11 }}>
                  <Icon color={cssVar.colorTextSecondary} icon={RotateCcwIcon} />
                  <Text style={{ fontSize: 11 }} type={'secondary'}>
                    {t('heteroAgent.claudeQuota.calendar.legendReset')}
                  </Text>
                </Flexbox>
              )}
            </Flexbox>
          </Flexbox>
        </div>
      </div>
    );
  },
);

QuotaCalendar.displayName = 'QuotaCalendar';

const CALENDAR_TITLE_KEYS: Record<
  QuotaCalendarProvider,
  | 'heteroAgent.claudeQuota.calendar.title'
  | 'heteroAgent.codexQuota.calendar.title'
  | 'heteroAgent.kimiCodeQuota.calendar.title'
> = {
  'claude-code': 'heteroAgent.claudeQuota.calendar.title',
  'codex': 'heteroAgent.codexQuota.calendar.title',
  'kimi-code': 'heteroAgent.kimiCodeQuota.calendar.title',
};

/** Calling this opens the modal — `createModal` mounts immediately. */
export const openQuotaCalendarModal = (
  params: {
    agentId?: string;
    deviceId?: string;
    externalAccountId?: string;
    provider?: QuotaCalendarProvider;
  } = {},
): ModalInstance => {
  const provider = params.provider ?? 'claude-code';
  return createModal({
    content: (
      <QuotaCalendar
        agentId={params.agentId}
        deviceId={params.deviceId}
        externalAccountId={params.externalAccountId}
        provider={provider}
      />
    ),
    footer: null,
    title: i18nT(CALENDAR_TITLE_KEYS[provider], { ns: 'chat' }),
    width: 1040,
  });
};

export default QuotaCalendar;
