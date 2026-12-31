'use client';

import { Button, confirmModal, Flexbox, Progress, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Play, RotateCcw } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AsyncBoundary from '@/components/AsyncBoundary';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { runSelectors, useEvalStore } from '@/store/eval';
import { useDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';

import { createBatchResumeModal } from './features/BatchResumeModal';
import CaseResultsTable from './features/CaseResultsTable';
import BenchmarkCharts from './features/Charts/BenchmarkCharts';
import IdleState from './features/IdleState';
import PendingState from './features/PendingState';
import { getResumeTarget } from './features/resumeTarget';
import RunHeader from './features/RunHeader';
import RunningState from './features/RunningState';
import StatsCards from './features/StatsCards';

const POLLING_INTERVAL = 3000;

const styles = stylex.create({
  panel: {
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  panelBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-space2xl'],
    padding: densityTokens['--lobe-density-space2xl'],
  },
  panelHeader: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-space2xl'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  panelLabel: {
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  stateBody: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: '430px',
    padding: densityTokens['--lobe-density-space2xl'],
  },
});

const RunDetail = memo(() => {
  const { t } = useTranslation('eval');
  const { benchmarkId, runId } = useParams<{ benchmarkId: string; runId: string }>();
  const useFetchRunDetail = useEvalStore((s) => s.useFetchRunDetail);
  const useFetchRunResults = useEvalStore((s) => s.useFetchRunResults);
  const retryRunErrors = useEvalStore((s) => s.retryRunErrors);
  const retryRunCase = useEvalStore((s) => s.retryRunCase);
  const resumeRunCase = useEvalStore((s) => s.resumeRunCase);
  const batchResumeRunCases = useEvalStore((s) => s.batchResumeRunCases);
  const runDetail = useEvalStore(runSelectors.getRunDetailById(runId!));
  const runResults = useEvalStore(runSelectors.getRunResultsById(runId!));
  const isActive = useEvalStore(runSelectors.isRunActive(runId!));
  const [retrying, setRetrying] = useState(false);
  const { tokens } = useDensity();

  const pollingConfig = { refreshInterval: isActive ? POLLING_INTERVAL : 0 };

  const { error, isHydrated, isValidating, revalidate } = useFetchRunDetail(runId!, pollingConfig);
  useFetchRunResults(runId!, pollingConfig);

  const hasResults = !!runResults?.results?.length;
  const isFinished =
    runDetail?.status === 'completed' ||
    runDetail?.status === 'failed' ||
    runDetail?.status === 'aborted';

  const metrics = runDetail?.metrics;
  const completedCases = metrics?.completedCases ?? 0;
  const totalCases = metrics?.totalCases ?? 0;
  const progress = totalCases > 0 ? Math.round((completedCases / totalCases) * 100) : 0;
  const showProgress = totalCases > 0 && progress < 100;
  const errorCount = (metrics?.errorCases ?? 0) + (metrics?.timeoutCases ?? 0);
  const canRetry = isFinished && errorCount > 0;

  const k = runDetail?.config?.k ?? 1;
  const canBatchResume = (runResults?.results ?? []).some(
    (result: any) => !!getResumeTarget(result, k),
  );

  // Skeleton → error → (resolved-null) blank, instead of a bare `return null`
  // that flashed blank on the happy path and stayed permanently blank on a
  // failed fetch (ux Read §1.1). A page-level failure gets a reason + Reload.
  return (
    <AsyncBoundary
      data={runDetail}
      error={error}
      errorVariant={'page'}
      isEmpty={!runDetail}
      isLoading={!isHydrated || isValidating}
      loading={<RouteLoading />}
      onRetry={() => void revalidate()}
    >
      {runDetail && (
        <Flexbox
          gap={tokens.space3xl}
          padding={tokens.space3xl}
          style={{ margin: '0 auto', maxWidth: 1440, width: '100%' }}
        >
          <RunHeader
            benchmarkId={benchmarkId!}
            hideStart={runDetail.status === 'idle'}
            run={runDetail}
          />

          {/* Report panel (when finished) or state panel (when not finished) */}
          {isFinished ? (
            <section {...stylex.props(styles.panel)}>
              <header {...stylex.props(styles.panelHeader)}>
                <span {...stylex.props(styles.panelLabel)}>{t('run.detail.report')}</span>
              </header>
              <div {...stylex.props(styles.panelBody)}>
                <StatsCards k={k} metrics={runDetail.metrics ?? undefined} />
                {hasResults && (
                  <BenchmarkCharts
                    benchmarkId={benchmarkId!}
                    results={runResults.results}
                    runId={runId!}
                  />
                )}
              </div>
            </section>
          ) : (
            <section {...stylex.props(styles.panel)}>
              <header {...stylex.props(styles.panelHeader)}>
                <span {...stylex.props(styles.panelLabel)}>{t('run.detail.report')}</span>
              </header>
              <div {...stylex.props(styles.stateBody)}>
                {runDetail.status === 'running' ? (
                  <RunningState />
                ) : runDetail.status === 'pending' ? (
                  <PendingState hint={t('run.pending.hint')} />
                ) : runDetail.status === 'external' ? (
                  <PendingState hint={t('run.external.hint')} />
                ) : (
                  <IdleState run={runDetail} />
                )}
              </div>
            </section>
          )}

          {/* Case Results (always shown when results exist) */}
          {hasResults && (
            <section {...stylex.props(styles.panel)}>
              <header {...stylex.props(styles.panelHeader)}>
                <span {...stylex.props(styles.panelLabel)}>{t('run.detail.caseResults')}</span>
                {(showProgress || canRetry || canBatchResume) && (
                  <Flexbox horizontal align="center" gap={8}>
                    {showProgress && (
                      <>
                        <Text fontSize={12} style={{ whiteSpace: 'nowrap' }} type={'secondary'}>
                          {completedCases}/{totalCases} {t('run.detail.progressCases')}
                        </Text>
                        <Progress
                          percent={progress}
                          showInfo={false}
                          size="small"
                          status={isActive ? 'active' : undefined}
                          style={{ margin: 0, width: 120 }}
                        />
                        <Text fontSize={12} type={'secondary'}>
                          {progress}%
                        </Text>
                      </>
                    )}
                    {canBatchResume && (
                      <Button
                        icon={<Play size="1em" />}
                        size="small"
                        onClick={() =>
                          createBatchResumeModal({
                            onConfirm: (targets) => batchResumeRunCases(runId!, targets),
                            runId: runId!,
                          })
                        }
                      >
                        {t('run.actions.batchResume')}
                      </Button>
                    )}
                    {canRetry && (
                      <Button
                        icon={<RotateCcw size="1em" />}
                        loading={retrying}
                        size="small"
                        onClick={() => {
                          confirmModal({
                            content: t('run.actions.retryErrors.confirm'),
                            onOk: async () => {
                              setRetrying(true);
                              try {
                                await retryRunErrors(runId!);
                              } finally {
                                setRetrying(false);
                              }
                            },
                            title: t('run.actions.retryErrors'),
                          });
                        }}
                      >
                        {t('run.actions.retryErrors')}
                      </Button>
                    )}
                  </Flexbox>
                )}
              </header>
              <CaseResultsTable
                benchmarkId={benchmarkId!}
                k={k}
                results={runResults.results}
                runId={runId!}
                runStatus={runDetail.status}
                onResumeCase={(testCaseId, threadId) => resumeRunCase(runId!, testCaseId, threadId)}
                onRetryCase={(testCaseId) => retryRunCase(runId!, testCaseId)}
              />
            </section>
          )}
        </Flexbox>
      )}
    </AsyncBoundary>
  );
});

export default RunDetail;
