'use client';

import { createStaticStyles, Flexbox } from '@lobehub/ui';
import { memo } from 'react';
import { useParams } from 'react-router';

import AsyncError from '@/components/AsyncError';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { experimentSelectors, useEvalStore } from '@/store/eval';
import { useDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import BenchmarksSection from './BenchmarksSection';
import ExperimentHeader from './ExperimentHeader';
import ExperimentStats from './ExperimentStats';
import RunsSection from './RunsSection';
import ScopedDatasetsSection from './ScopedDatasetsSection';
import { useExperimentActions } from './useExperimentActions';

const styles = createStaticStyles(({ css }) => ({
  container: css`
    overflow-y: auto;
    padding-block: ${densityVars.space3xl};
    padding-inline: ${densityVars.space4xl};
  `,
}));

/**
 * Experiment workspace page. Thin orchestrator: one fetch populates the single
 * experiment-detail payload (benchmarks + datasets + runs); every section is a
 * focused component fed by the shared useExperimentActions.
 */
const ExperimentDetailPage = memo(() => {
  const { experimentId } = useParams<{ experimentId: string }>();
  const useFetchExperimentDetail = useEvalStore((s) => s.useFetchExperimentDetail);
  const experiment = useEvalStore(experimentSelectors.getExperimentDetailById(experimentId || ''));

  const { error, isLoading, mutate } = useFetchExperimentDetail(experimentId);

  const actions = useExperimentActions(experiment);
  const { tokens } = useDensity();

  if (!experiment) {
    if (isLoading || !error) return <RouteLoading />;
    return <AsyncError error={error} variant={'page'} onRetry={() => void mutate()} />;
  }

  return (
    <Flexbox className={styles.container} gap={tokens.space3xl} height="100%" width="100%">
      <ExperimentHeader experiment={experiment} />
      <ExperimentStats datasetCount={experiment.datasets.length} experiment={experiment} />
      <BenchmarksSection actions={actions} experiment={experiment} />
      <ScopedDatasetsSection actions={actions} />
      <RunsSection actions={actions} experiment={experiment} />
    </Flexbox>
  );
});

export default ExperimentDetailPage;
