'use client';

import { Button, createStaticStyles, cssVar, Empty, Flexbox, Skeleton, Text } from '@lobehub/ui';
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
import { densityVars } from '@/styles/densityVars';

import BenchmarkCard from './features/BenchmarkCard';
import { createCreateBenchmarkModal } from './features/CreateBenchmarkModal';
import { createExperimentModal, ExperimentSummaryCard } from './features/Experiments';

const styles = createStaticStyles(({ css }) => ({
  container: css`
    overflow-y: auto;
    padding-block: ${densityVars.space3xl};
    padding-inline: ${densityVars.space4xl};
  `,
  grid: css`
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(480px, 1fr));
    gap: ${densityVars.space2xl};
  `,
  datasetRow: css`
    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;

    padding-block: ${densityVars.spaceLg};
    padding-inline: ${densityVars.cardPadding};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    color: inherit;
    text-decoration: none;

    transition: border-color 0.15s ease;

    &:hover {
      border-color: ${cssVar.colorBorder};
    }
  `,
  datasetIcon: css`
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 32px;
    height: 32px;
    border-radius: 10px;

    background: ${cssVar.colorFillTertiary};
  `,
  skeletonCard: css`
    padding: ${densityVars.space2xl};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};
    background: ${cssVar.colorBgContainer};
  `,
  title: css`
    margin: 0;
    line-height: 1.3;
  `,
}));

// Loading placeholder that reuses the benchmark-card chrome so loading → loaded
// is a content swap, not a relayout (ux §4.1).
const SkeletonGrid = memo(() => {
  const { tokens } = useDensity();

  return (
    <div className={styles.grid}>
      {[0, 1, 2, 3].map((i) => (
        <Flexbox className={styles.skeletonCard} gap={tokens.sectionGap} key={i}>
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
    <Flexbox className={styles.container} gap={tokens.space4xl} height={'100%'} width={'100%'}>
      {/* Header */}
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
        <Flexbox gap={4} style={{ minWidth: 0 }}>
          <Text
            ellipsis
            as={'h1'}
            className={styles.title}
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
          <div className={styles.grid}>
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
          <div className={styles.grid}>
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
          <div className={styles.grid}>
            {allDatasets.map(
              (dataset: {
                benchmarkId?: string | null;
                description?: string | null;
                id: string;
                name: string;
              }) => (
                <WorkspaceLink
                  className={styles.datasetRow}
                  key={dataset.id}
                  to={`/eval/datasets/${dataset.id}`}
                >
                  <div className={styles.datasetIcon}>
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
