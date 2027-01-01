'use client';

import { Button, Empty, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Database, FlaskConical, Plus } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import {
  benchmarkSelectors,
  datasetSelectors,
  experimentSelectors,
  useEvalStore,
} from '@/store/eval';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import BenchmarkCard from './features/BenchmarkCard';
import { createCreateBenchmarkModal } from './features/CreateBenchmarkModal';
import { createExperimentModal, ExperimentSummaryCard } from './features/Experiments';

const styles = stylex.create({
  container: {
    overflowY: 'auto',
    paddingBlock: densityTokens['--lobe-density-space3xl'],
    paddingInline: densityTokens['--lobe-density-space4xl'],
  },
  grid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fill, minmax(480px, 1fr))',
    gap: densityTokens['--lobe-density-space2xl'],
  },
  datasetRow: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    paddingBlock: densityTokens['--lobe-density-space-lg'],
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: cssVar.borderRadiusLG,
    color: 'inherit',
    textDecoration: 'none',
    transition: 'border-color 0.15s ease',
  },
  datasetIcon: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    borderRadius: '10px',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  skeletonCard: {
    padding: densityTokens['--lobe-density-space2xl'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  title: {
    margin: 0,
    lineHeight: 1.3,
  },
});

// Loading placeholder that reuses the benchmark-card chrome so loading → loaded
// is a content swap, not a relayout (ux §4.1).
const SkeletonGrid = memo(() => {
  const { tokens } = useDensity();

  return (
    <div {...stylex.props(styles.grid)}>
      {[0, 1, 2, 3].map((i) => (
        <Flexbox
          className={stylex.props(styles.skeletonCard).className}
          gap={tokens.sectionGap}
          key={i}
        >
          <Flexbox horizontal gap={12}>
            <Skeleton.Avatar shape={'square'} size={36} />
            <Flexbox flex={1} gap={8}>
              <Skeleton height={14} width={160} />
              <Skeleton height={12} width={220} />
            </Flexbox>
          </Flexbox>
          <Skeleton height={64} />
        </Flexbox>
      ))}
    </div>
  );
});

const EvalOverview = memo(() => {
  const { t } = useTranslation('eval');
  const { compact, tokens } = useDensity();
  // The Evaluation Lab shows its own benchmarks, datasets and experiments;
  // Lobe Bench's live in the same tables and have their own pages.
  const benchmarkList = useEvalStore(benchmarkSelectors.agentBenchmarkList);
  const useFetchBenchmarks = useEvalStore((s) => s.useFetchBenchmarks);
  const useFetchAllDatasets = useEvalStore((s) => s.useFetchAllDatasets);
  const { data, isLoading, error, mutate } = useFetchBenchmarks();
  useFetchAllDatasets();
  const allDatasets = useEvalStore(datasetSelectors.agentDatasets);

  const experimentList = useEvalStore(experimentSelectors.agentExperimentList);
  const useFetchExperiments = useEvalStore((s) => s.useFetchExperiments);
  const {
    data: experimentData,
    isLoading: isLoadingExperiments,
    error: experimentError,
    mutate: mutateExperiments,
  } = useFetchExperiments();

  // Purpose-built onboarding empty — only reached when the fetch succeeded with
  // zero benchmarks. A *failed* fetch is gated ahead of this by AsyncBoundary so
  // we never invite the user to re-create benchmarks they already own (ux Read
  // §1.1 error-as-empty trap).
  const emptyState = (
    <Flexbox align={'center'} flex={1} justify={'center'}>
      <Empty description={t('benchmark.empty')} icon={FlaskConical}>
        <Button
          icon={Plus}
          style={{ marginTop: 16 }}
          variant={'primary'}
          onClick={() => createCreateBenchmarkModal()}
        >
          {t('overview.createBenchmark')}
        </Button>
      </Empty>
    </Flexbox>
  );

  // Same contract for the experiments grid (ux Read: empty is a real page with
  // a CTA, not a blank grid).
  const experimentsEmptyState = (
    <Flexbox align={'center'} flex={1} justify={'center'}>
      <Empty description={t('experiment.empty')} icon={FlaskConical}>
        <Button
          icon={Plus}
          style={{ marginTop: 16 }}
          variant={'primary'}
          onClick={() => createExperimentModal()}
        >
          {t('overview.createExperiment')}
        </Button>
      </Empty>
    </Flexbox>
  );

  return (
    <Flexbox
      className={stylex.props(styles.container).className}
      gap={tokens.space4xl}
      height={'100%'}
      width={'100%'}
    >
      {/* Header */}
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
        <Flexbox gap={4} style={{ minWidth: 0 }}>
          <Text
            ellipsis
            as={'h1'}
            className={stylex.props(styles.title).className}
            fontSize={compact ? 24 : 30}
            weight={600}
          >
            {t('overview.title')}
          </Text>
          <Text type={'secondary'}>{t('overview.subtitle')}</Text>
        </Flexbox>
        {benchmarkList.length > 0 && (
          <Button icon={Plus} variant={'primary'} onClick={() => createCreateBenchmarkModal()}>
            {t('overview.createBenchmark')}
          </Button>
        )}
      </Flexbox>

      {/* Experiments */}
      <Flexbox gap={tokens.sectionGap}>
        <Flexbox horizontal align={'center'} justify={'space-between'}>
          <Text as={'h2'} style={{ fontSize: tokens.titleFontSize, fontWeight: 600, margin: 0 }}>
            {t('overview.sections.experiments.title')}
          </Text>
          <Button icon={Plus} size={'small'} onClick={() => createExperimentModal()}>
            {t('overview.createExperiment')}
          </Button>
        </Flexbox>
        <AsyncBoundary
          data={experimentData}
          empty={experimentsEmptyState}
          error={experimentError}
          errorVariant={'block'}
          isEmpty={experimentList.length === 0}
          isLoading={isLoadingExperiments}
          loading={<SkeletonGrid />}
          onRetry={() => mutateExperiments()}
        >
          <div {...stylex.props(styles.grid)}>
            {experimentList.map((experiment) => (
              <ExperimentSummaryCard experiment={experiment} key={experiment.id} />
            ))}
          </div>
        </AsyncBoundary>
      </Flexbox>

      {/* Benchmarks */}
      <Flexbox gap={tokens.sectionGap}>
        <Text as={'h2'} style={{ fontSize: tokens.titleFontSize, fontWeight: 600, margin: 0 }}>
          {t('overview.sections.benchmarks.title')}
        </Text>
        {/* Body: error / loading / empty / grid (error gated before empty) */}
        <AsyncBoundary
          data={data}
          empty={emptyState}
          error={error}
          errorVariant={'block'}
          isEmpty={benchmarkList.length === 0}
          isLoading={isLoading}
          loading={<SkeletonGrid />}
          onRetry={() => mutate()}
        >
          <div {...stylex.props(styles.grid)}>
            {benchmarkList.map((benchmark: any) => (
              <BenchmarkCard
                bestScore={benchmark.bestScore}
                datasetCount={benchmark.datasetCount}
                description={benchmark.description}
                id={benchmark.id}
                key={benchmark.id}
                name={benchmark.name}
                recentRuns={benchmark.recentRuns}
                runCount={benchmark.runCount}
                source={benchmark.source}
                tags={benchmark.tags}
                testCaseCount={benchmark.testCaseCount}
              />
            ))}
          </div>
        </AsyncBoundary>
      </Flexbox>

      {/* Every dataset, benchmark-owned or not. A dataset need not belong to a
          benchmark, and every other listing is benchmark-scoped, so this is the
          only place all of them are visible. */}
      <Flexbox gap={tokens.sectionGap}>
        <Text as={'h2'} style={{ fontSize: tokens.titleFontSize, fontWeight: 600, margin: 0 }}>
          {t('overview.sections.datasets.title')}
        </Text>
        {allDatasets && allDatasets.length > 0 ? (
          <div {...stylex.props(styles.grid)}>
            {allDatasets.map(
              (dataset: {
                benchmarkId?: string | null;
                description?: string | null;
                id: string;
                name: string;
              }) => (
                <WorkspaceLink
                  {...stylex.props(styles.datasetRow)}
                  key={dataset.id}
                  to={`/eval/datasets/${dataset.id}`}
                >
                  <div {...stylex.props(styles.datasetIcon)}>
                    <Database size={ICON_SIZE.md} style={{ color: cssVar.colorTextSecondary }} />
                  </div>
                  <Flexbox gap={2} style={{ minWidth: 0 }}>
                    <Text ellipsis weight={500}>
                      {dataset.name}
                    </Text>
                    <Text ellipsis fontSize={12} type="secondary">
                      {dataset.description || t('overview.sections.datasets.noBenchmark')}
                    </Text>
                  </Flexbox>
                </WorkspaceLink>
              ),
            )}
          </div>
        ) : (
          <Text fontSize={12} type="secondary">
            {t('overview.sections.datasets.empty')}
          </Text>
        )}
      </Flexbox>
    </Flexbox>
  );
});

export default EvalOverview;
