'use client';

import { Button, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  Activity,
  ArrowRight,
  Award,
  BarChart3,
  Database,
  FlaskConical,
  Gauge,
  LoaderPinwheel,
  Play,
  Server,
  Target,
  TrendingUp,
  Trophy,
  Upload,
  User,
  Volleyball,
  Zap,
} from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import Sparkline from '../Sparkline';
import StatusBadge from '../StatusBadge';

const SYSTEM_ICONS = [
  LoaderPinwheel,
  Volleyball,
  Server,
  Target,
  Award,
  Trophy,
  Activity,
  BarChart3,
  TrendingUp,
  Gauge,
  Zap,
];

const getSystemIcon = (id: string) => {
  const hash = id.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return SYSTEM_ICONS[hash % SYSTEM_ICONS.length];
};

const styles = stylex.create({
  card: {
    height: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    transition: {
      'default': 'border-color 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
  },
  // Tonal hero band that carries the headline metric — the first thing the eye
  // lands on, separated from the identity row by a subtle fill.
  metricBand: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  metricValue: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeHeading2,
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorText,
  },
  ctaBand: {
    paddingBlock: '24px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    textAlign: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  detailLink: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    borderRadius: cssVar.borderRadiusSM,
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
    transition: {
      'default': 'color 0.15s ease, background 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  iconBox: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: densityTokens['--lobe-density-list-icon-size'],
    height: densityTokens['--lobe-density-list-icon-size'],
    borderRadius: cssVar.borderRadius,
  },
  name: {
    fontSize: cssVar.fontSizeLG,
    fontWeight: 600,
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorPrimary },
    textDecoration: 'none',
    transition: {
      'default': 'color 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
  },
  statDivider: {
    width: '1px',
    height: '24px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  statValue: {
    fontFamily: cssVar.fontFamilyCode,
    fontWeight: 600,
    color: cssVar.colorText,
  },
});

interface BenchmarkCardProps {
  bestScore?: number;
  datasetCount?: number;
  description?: string;
  id: string;
  name: string;
  recentRuns?: any[];
  runCount?: number;
  source?: 'system' | 'user';
  tags?: string[];
  testCaseCount?: number;
}

// One labeled figure in the stat strip (big mono number over a quiet label).
const Stat = memo<{ label: string; value: number | string }>(({ value, label }) => (
  <Flexbox gap={2}>
    <Text className={stylex.props(styles.statValue).className} fontSize={16}>
      {value}
    </Text>
    <Text color={cssVar.colorTextTertiary} fontSize={12}>
      {label}
    </Text>
  </Flexbox>
));

const BenchmarkCard = memo<BenchmarkCardProps>(
  ({
    id,
    name,
    description,
    testCaseCount,
    recentRuns,
    runCount = 0,
    bestScore,
    source,
    tags,
    datasetCount = 0,
  }) => {
    const { t } = useTranslation('eval');
    const allRunCount = runCount || recentRuns?.length || 0;
    const hasDatasets = datasetCount > 0;
    const systemIcon = useMemo(() => getSystemIcon(id), [id]);
    const isUser = source === 'user';

    // Pass-rate trend: recentRuns arrives newest-first, so reverse a copy to read
    // left→right oldest→newest. Drop runs that never produced a rate.
    const trend = useMemo(() => {
      const rates = (recentRuns ?? [])
        .map((r) => r?.metrics?.passRate)
        .filter((v): v is number => typeof v === 'number');
      return rates.reverse();
    }, [recentRuns]);

    const bestRate = trend.length > 0 ? Math.max(...trend) : undefined;
    const latestRun = recentRuns?.[0];
    const { tokens } = useDensity();

    return (
      <Flexbox
        className={stylex.props(styles.card).className}
        gap={tokens.sectionGap}
        justify={'space-between'}
        padding={tokens.space2xl}
      >
        <Flexbox gap={tokens.sectionGap}>
          {/* Identity */}
          <Flexbox horizontal align={'flex-start'} gap={12} justify={'space-between'}>
            <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0 }}>
              <div
                {...sx(styles.iconBox, {
                  background: isUser ? cssVar.colorSuccessBg : cssVar.colorPrimaryBg,
                })}
              >
                <Icon
                  icon={isUser ? User : systemIcon}
                  size={tokens.largeIconSize}
                  style={{ color: isUser ? cssVar.colorSuccess : cssVar.colorPrimary }}
                />
              </div>
              <Flexbox gap={2} style={{ minWidth: 0 }}>
                <WorkspaceLink {...stylex.props(styles.name)} to={`/eval/bench/${id}`}>
                  {name}
                </WorkspaceLink>
                {description && (
                  <Text color={cssVar.colorTextTertiary} fontSize={12} lineClamp={1}>
                    {description}
                  </Text>
                )}
              </Flexbox>
            </Flexbox>
            <WorkspaceLink {...stylex.props(styles.detailLink)} to={`/eval/bench/${id}`}>
              <Icon icon={ArrowRight} size={ICON_SIZE.md} />
            </WorkspaceLink>
          </Flexbox>

          {/* Hero metric band — headline pass rate + trend, or a focused CTA */}
          {!hasDatasets ? (
            <Flexbox align={'center'} className={stylex.props(styles.ctaBand).className} gap={8}>
              <Icon
                icon={Database}
                size={ICON_SIZE.xxl}
                style={{ color: cssVar.colorTextQuaternary }}
              />
              <Flexbox align={'center'} gap={2}>
                <Text color={cssVar.colorTextTertiary}>{t('benchmark.card.noDataset')}</Text>
                <Text color={cssVar.colorTextQuaternary} fontSize={12}>
                  {t('benchmark.card.noDatasetHint')}
                </Text>
              </Flexbox>
              <WorkspaceLink style={{ textDecoration: 'none' }} to={`/eval/bench/${id}`}>
                <Button icon={Upload} size={'small'} variant={'secondary'}>
                  {t('benchmark.card.importDataset')}
                </Button>
              </WorkspaceLink>
            </Flexbox>
          ) : bestRate !== undefined ? (
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.metricBand).className}
              justify={'space-between'}
            >
              <Flexbox gap={4}>
                <span {...stylex.props(styles.metricValue)}>{(bestRate * 100).toFixed(0)}%</span>
                <Flexbox horizontal align={'center'} gap={8}>
                  <Text color={cssVar.colorTextTertiary} fontSize={12}>
                    {t('benchmark.card.bestPassRate')}
                  </Text>
                  {latestRun?.status && <StatusBadge status={latestRun.status} />}
                </Flexbox>
              </Flexbox>
              {trend.length > 1 && <Sparkline values={trend} />}
            </Flexbox>
          ) : (
            <Flexbox align={'center'} className={stylex.props(styles.ctaBand).className} gap={8}>
              <Icon
                icon={FlaskConical}
                size={ICON_SIZE.xxl}
                style={{ color: cssVar.colorTextQuaternary }}
              />
              <Flexbox align={'center'} gap={2}>
                <Text color={cssVar.colorTextTertiary}>{t('benchmark.card.empty')}</Text>
                <Text color={cssVar.colorTextQuaternary} fontSize={12}>
                  {t('benchmark.card.emptyHint')}
                </Text>
              </Flexbox>
              <WorkspaceLink style={{ textDecoration: 'none' }} to={`/eval/bench/${id}?tab=runs`}>
                <Button icon={Play} size={'small'} variant={'secondary'}>
                  {t('benchmark.card.startFirst')}
                </Button>
              </WorkspaceLink>
            </Flexbox>
          )}
        </Flexbox>

        {/* Stat strip + tags (pinned) */}
        <Flexbox gap={tokens.sectionGap}>
          <Flexbox horizontal align={'center'} gap={tokens.space2xl}>
            <Stat label={t('sidebar.datasets')} value={datasetCount} />
            <span {...stylex.props(styles.statDivider)} />
            <Stat label={t('benchmark.card.casesLabel')} value={testCaseCount || 0} />
            <span {...stylex.props(styles.statDivider)} />
            <Stat label={t('benchmark.card.evalsLabel')} value={allRunCount} />
            {bestScore !== undefined && (
              <>
                <span {...stylex.props(styles.statDivider)} />
                <Stat label={t('benchmark.card.bestScore')} value={bestScore.toFixed(1)} />
              </>
            )}
          </Flexbox>

          {tags && tags.length > 0 && (
            <Flexbox horizontal gap={4} style={{ flexWrap: 'wrap' }}>
              {tags.slice(0, 4).map((tag) => (
                <Tag key={tag} size={'small'}>
                  {tag}
                </Tag>
              ))}
              {tags.length > 4 && <Tag size={'small'}>+{tags.length - 4}</Tag>}
            </Flexbox>
          )}
        </Flexbox>
      </Flexbox>
    );
  },
);

export default BenchmarkCard;
