'use client';

import type { AgentEvalRunListItem } from '@lobechat/types';
import { formatCost } from '@lobechat/utils';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleDollarSign, Clock, Layers, type LucideIcon, Trophy } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import Sparkline from '../../../../features/Sparkline';
import { formatDuration, formatDurationMinutes } from '../../../../utils';
import BenchmarkTitleBar from './TitleBar';
import { topPerformersOf } from './topPerformers';

const RANK_COLORS = [cssVar.colorPrimary, cssVar.colorSuccess, cssVar.colorTextQuaternary];

const styles = stylex.create({
  heroBand: {
    padding: densityTokens['--lobe-density-space2xl'],
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  heroValue: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeHeading1,
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorText,
  },
  statCard: {
    flex: '1',
    minWidth: 0,
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
  },
  statIcon: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '36px',
    height: '36px',
    borderRadius: cssVar.borderRadius,
  },
  statLabel: {
    fontSize: cssVar.fontSizeSM,
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
  },
});

interface BenchmarkHeaderProps {
  benchmark: any;
  completedRuns: AgentEvalRunListItem[];
  datasets: any[];
  onBenchmarkUpdate?: (benchmark: any) => void;
  runCount: number;
  systemIcon?: LucideIcon;
  /** Label of the top-performers card; defaults to "Top Agents". */
  topLabel?: string;
  totalCases: number;
}

const BenchmarkHeader = memo<BenchmarkHeaderProps>(
  ({ benchmark, completedRuns, datasets, onBenchmarkUpdate, systemIcon, topLabel, totalCases }) => {
    const { t } = useTranslation('eval');

    // === Stats Computations ===

    const hasDatasets = datasets.length > 0;
    const hasCompletedRuns = completedRuns.length > 0;

    // Top performers: an Agent's runs, or a model contender's runs (Lobe Bench), by average pass rate.
    const topAgents = useMemo(
      () => (hasCompletedRuns ? topPerformersOf(completedRuns) : []),
      [completedRuns, hasCompletedRuns],
    );

    // Best agent for the summary line
    const bestAgent = topAgents.length > 0 ? topAgents[0] : null;

    // Pass-rate trend across completed runs (reversed to read oldest→newest) for
    // the hero sparkline; the best rate anchors the headline number.
    const passRateTrend = useMemo(() => {
      const rates = completedRuns
        .map((r) => r.passRate ?? r.metrics?.passRate)
        .filter((v): v is number => typeof v === 'number');
      return rates.reverse();
    }, [completedRuns]);
    const bestPassRate = passRateTrend.length > 0 ? Math.max(...passRateTrend) : undefined;

    // Avg Duration
    const avgDuration = useMemo(() => {
      if (!hasCompletedRuns) return null;
      const durations = completedRuns
        .map((r) => r.metrics?.duration ?? r.totalDuration)
        .filter((d): d is number => d != null && d > 0);
      if (durations.length === 0) return null;
      return durations.reduce((a, b) => a + b, 0) / durations.length;
    }, [completedRuns, hasCompletedRuns]);

    // P99 Duration
    const p99Duration = useMemo(() => {
      if (!hasCompletedRuns) return null;
      const durations = completedRuns
        .map((r) => r.metrics?.duration ?? r.totalDuration)
        .filter((d): d is number => d != null && d > 0)
        .sort((a, b) => a - b);
      if (durations.length === 0) return null;
      const idx = Math.ceil(durations.length * 0.99) - 1;
      return durations[idx];
    }, [completedRuns, hasCompletedRuns]);

    // Avg Cost
    const avgCost = useMemo(() => {
      if (!hasCompletedRuns) return null;
      const costs = completedRuns
        .map((r) => r.metrics?.totalCost ?? r.totalCost)
        .filter((c): c is number => c != null && c > 0);
      if (costs.length === 0) return null;
      return costs.reduce((a, b) => a + b, 0) / costs.length;
    }, [completedRuns, hasCompletedRuns]);

    return (
      <>
        {/* Header */}
        <BenchmarkTitleBar
          benchmark={benchmark}
          systemIcon={systemIcon}
          onBenchmarkUpdate={onBenchmarkUpdate}
        />

        {/* Results hero — headline best pass rate + trend across completed runs.
            Always rendered (shows a muted dash before the first completed run) so
            the benchmark always leads with its outcome. */}
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.heroBand).className}
          gap={16}
          justify={'space-between'}
        >
          <Flexbox gap={6}>
            <span {...stylex.props(styles.heroValue)}>
              {bestPassRate !== undefined ? `${(bestPassRate * 100).toFixed(0)}%` : '—'}
            </span>
            <Text color={cssVar.colorTextSecondary} fontSize={14}>
              {bestAgent
                ? t('benchmark.detail.stats.bestPerformance', {
                    agent: bestAgent.name,
                    passRate: (bestAgent.avgPassRate * 100).toFixed(1),
                  })
                : t('benchmark.card.bestPassRate')}
            </Text>
          </Flexbox>
          {passRateTrend.length > 1 && <Sparkline values={passRateTrend} width={220} />}
        </Flexbox>

        {/* Stats Cards */}
        <Flexbox horizontal gap={12}>
          {/* Card 1: Top Agents */}
          <div {...stylex.props(styles.statCard)}>
            <Flexbox gap={12}>
              <Flexbox horizontal align="center" gap={8}>
                <div {...sx(styles.statIcon, { background: cssVar.colorWarningBg })}>
                  <Trophy size={ICON_SIZE.md} style={{ color: cssVar.colorWarning }} />
                </div>
                <span {...stylex.props(styles.statLabel)}>
                  {topLabel ?? t('benchmark.detail.stats.topAgents')}
                </span>
              </Flexbox>

              {!hasDatasets && !hasCompletedRuns && (
                <span
                  style={{
                    color: cssVar.colorTextQuaternary,
                    fontSize: cssVar.fontSizeXL,
                    fontWeight: 600,
                  }}
                >
                  --
                </span>
              )}

              {hasDatasets && !hasCompletedRuns && (
                <Flexbox gap={2}>
                  <span
                    style={{
                      color: cssVar.colorTextQuaternary,
                      fontSize: cssVar.fontSizeXL,
                      fontWeight: 600,
                    }}
                  >
                    {t('benchmark.detail.stats.waiting')}
                  </span>
                  <span style={{ color: cssVar.colorTextQuaternary, fontSize: cssVar.fontSizeSM }}>
                    {t('benchmark.detail.stats.noEvalRecord')}
                  </span>
                </Flexbox>
              )}

              {hasCompletedRuns && topAgents.length > 0 && (
                <Flexbox gap={6}>
                  {topAgents.map((agent, idx) => (
                    <Flexbox
                      horizontal
                      align="center"
                      gap={8}
                      justify="space-between"
                      key={agent.name}
                    >
                      <Flexbox horizontal align="center" gap={8} style={{ minWidth: 0 }}>
                        <span
                          style={{
                            color: RANK_COLORS[idx] || RANK_COLORS[2],
                            fontFamily: cssVar.fontFamilyCode,
                            fontSize: cssVar.fontSizeSM,
                            fontWeight: 600,
                            minWidth: 14,
                            textAlign: 'center',
                          }}
                        >
                          {idx + 1}
                        </span>
                        <span
                          title={agent.name}
                          style={{
                            color: cssVar.colorText,
                            fontSize: cssVar.fontSize,
                            fontWeight: 500,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {agent.name}
                        </span>
                      </Flexbox>
                      <span
                        style={{
                          color: cssVar.colorTextSecondary,
                          flex: 'none',
                          fontFamily: cssVar.fontFamilyCode,
                          fontSize: cssVar.fontSize,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {(agent.avgPassRate * 100).toFixed(1)}%
                      </span>
                    </Flexbox>
                  ))}
                </Flexbox>
              )}
            </Flexbox>
          </div>

          {/* Card 2: Data Scale */}
          <div {...stylex.props(styles.statCard)}>
            <Flexbox gap={12}>
              <Flexbox horizontal align="center" gap={8}>
                <div {...sx(styles.statIcon, { background: cssVar.colorPrimaryBg })}>
                  <Layers size={ICON_SIZE.md} style={{ color: cssVar.colorPrimary }} />
                </div>
                <span {...stylex.props(styles.statLabel)}>
                  {t('benchmark.detail.stats.dataScale')}
                </span>
                {totalCases === 0 && (
                  <span
                    style={{
                      backgroundColor: cssVar.colorWarningBg,
                      borderRadius: cssVar.borderRadiusXS,
                      color: cssVar.colorWarning,
                      fontSize: cssVar.fontSizeSM,
                      paddingBlock: 2,
                      paddingInline: 8,
                    }}
                  >
                    {t('benchmark.detail.stats.needSetup')}
                  </span>
                )}
              </Flexbox>

              <Flexbox gap={2}>
                <Flexbox horizontal align="baseline" gap={4}>
                  <span
                    style={{
                      color: cssVar.colorText,
                      fontFamily: cssVar.fontFamilyCode,
                      fontSize: cssVar.fontSizeHeading3,
                      fontWeight: 600,
                    }}
                  >
                    {totalCases}
                  </span>
                  {totalCases > 0 && (
                    <span style={{ color: cssVar.colorTextTertiary, fontSize: cssVar.fontSize }}>
                      Cases
                    </span>
                  )}
                </Flexbox>
                {totalCases === 0 ? (
                  <span style={{ color: cssVar.colorPrimary, fontSize: cssVar.fontSizeSM }}>
                    {t('benchmark.detail.stats.addFirstDataset')}
                  </span>
                ) : (
                  <span style={{ color: cssVar.colorTextQuaternary, fontSize: cssVar.fontSizeSM }}>
                    {datasets.length} Datasets
                  </span>
                )}
              </Flexbox>
            </Flexbox>
          </div>

          {/* Card 3: Avg Duration */}
          <div {...stylex.props(styles.statCard)}>
            <Flexbox gap={12}>
              <Flexbox horizontal align="center" gap={8}>
                <div {...sx(styles.statIcon, { background: cssVar.colorInfoBg })}>
                  <Clock size={ICON_SIZE.md} style={{ color: cssVar.colorInfo }} />
                </div>
                <span {...stylex.props(styles.statLabel)}>
                  {t('benchmark.detail.stats.avgDuration')}
                </span>
              </Flexbox>

              {avgDuration == null ? (
                <span
                  style={{
                    color: cssVar.colorTextQuaternary,
                    fontSize: cssVar.fontSizeXL,
                    fontWeight: 600,
                  }}
                >
                  --
                </span>
              ) : (
                <Flexbox gap={2}>
                  <Flexbox horizontal align="baseline" gap={4}>
                    <span
                      style={{
                        color: cssVar.colorText,
                        fontFamily: cssVar.fontFamilyCode,
                        fontSize: cssVar.fontSizeHeading3,
                        fontWeight: 600,
                      }}
                    >
                      {formatDurationMinutes(avgDuration)}
                    </span>
                    <span style={{ color: cssVar.colorTextTertiary, fontSize: cssVar.fontSize }}>
                      min
                    </span>
                  </Flexbox>
                  {p99Duration != null && (
                    <span
                      style={{ color: cssVar.colorTextQuaternary, fontSize: cssVar.fontSizeSM }}
                    >
                      P99: {formatDuration(p99Duration)}
                    </span>
                  )}
                </Flexbox>
              )}
            </Flexbox>
          </div>

          {/* Card 4: Avg Cost */}
          <div {...stylex.props(styles.statCard)}>
            <Flexbox gap={12}>
              <Flexbox horizontal align="center" gap={8}>
                <div {...sx(styles.statIcon, { background: cssVar.colorSuccessBg })}>
                  <CircleDollarSign size={ICON_SIZE.md} style={{ color: cssVar.colorSuccess }} />
                </div>
                <span {...stylex.props(styles.statLabel)}>
                  {t('benchmark.detail.stats.avgCost')}
                </span>
              </Flexbox>

              {avgCost == null ? (
                <span
                  style={{
                    color: cssVar.colorTextQuaternary,
                    fontSize: cssVar.fontSizeXL,
                    fontWeight: 600,
                  }}
                >
                  --
                </span>
              ) : (
                <Flexbox gap={2}>
                  <Flexbox horizontal align="baseline" gap={4}>
                    <span
                      style={{
                        color: cssVar.colorText,
                        fontFamily: cssVar.fontFamilyCode,
                        fontSize: cssVar.fontSizeHeading3,
                        fontWeight: 600,
                      }}
                    >
                      ${formatCost(avgCost)}
                    </span>
                    <span style={{ color: cssVar.colorTextTertiary, fontSize: cssVar.fontSize }}>
                      {t('benchmark.detail.stats.perRun')}
                    </span>
                  </Flexbox>
                  <span style={{ color: cssVar.colorTextQuaternary, fontSize: cssVar.fontSizeSM }}>
                    {t('benchmark.detail.stats.basedOnLastNRuns', {
                      count: completedRuns.length,
                    })}
                  </span>
                </Flexbox>
              )}
            </Flexbox>
          </div>
        </Flexbox>
      </>
    );
  },
);

export default BenchmarkHeader;
