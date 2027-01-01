'use client';

import { Block, Button, confirmModal, Flexbox, Skeleton, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Plus } from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { agentEvalService } from '@/services/agentEval';
import { testCaseSelectors, useEvalStore } from '@/store/eval';
import { densityTokens } from '@/styles/density.stylex';

import { createDatasetCreateModal } from '../../../../features/DatasetCreateModal';
import { createDatasetEditModal } from '../../../../features/DatasetEditModal';
import { createDatasetImportModal } from '../../../../features/DatasetImportModal';
import { createTestCaseCreateModal } from '../../../../features/TestCaseCreateModal';
import { useCreateRun } from '../RunCreateModal/useCreateRun';
import DatasetCard from './DatasetCard';
import EmptyState from './EmptyState';

const loadingStyles = stylex.create({
  card: {
    borderRadius: cssVar.borderRadiusLG,
  },
  header: {
    display: 'flex',
    gap: densityTokens['--lobe-density-content-gap'],
    alignItems: 'center',
    padding: densityTokens['--lobe-density-card-padding'],
  },
  icon: {
    flexShrink: 0,
    width: '32px',
    height: '32px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface DatasetsTabProps {
  benchmarkId: string;
  datasets: any[];
  loading?: boolean;
  onImport: () => void;
  onRefresh: () => void;
}

const DatasetsTab = memo<DatasetsTabProps>(
  ({ benchmarkId, datasets, loading: datasetsLoading, onImport, onRefresh }) => {
    const { t } = useTranslation('eval');

    const [expandedDs, setExpandedDs] = useState<string | null>(null);
    const [pagination, setPagination] = useState({ current: 1, pageSize: 5 });
    const [search, setSearch] = useState('');
    const [diffFilter, setDiffFilter] = useState<'all' | 'easy' | 'medium' | 'hard'>('all');

    const useFetchTestCases = useEvalStore((s) => s.useFetchTestCases);
    const refreshTestCases = useEvalStore((s) => s.refreshTestCases);

    // Fetch the expanded dataset's case page; the rows are read from the replica.
    // One query for the fetch and the reads: the rows only show for this exact page.
    const caseQuery = expandedDs
      ? {
          datasetId: expandedDs,
          limit: pagination.pageSize,
          offset: (pagination.current - 1) * pagination.pageSize,
        }
      : null;
    useFetchTestCases(caseQuery);

    const testCases = useEvalStore(testCaseSelectors.testCases(caseQuery));
    const total = useEvalStore(testCaseSelectors.testCaseTotal(caseQuery));
    const loading = useEvalStore(testCaseSelectors.isLoadingTestCases(caseQuery));

    const handleRefreshTestCases = useCallback(async () => {
      await refreshTestCases();
      onRefresh();
    }, [refreshTestCases, onRefresh]);

    const filteredCases = testCases.filter((c: any) => {
      if (diffFilter !== 'all' && c.metadata?.difficulty !== diffFilter) return false;
      if (search && !c.content?.input?.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    });

    const handleExpand = useCallback((datasetId: string) => {
      setExpandedDs((prev) => (prev === datasetId ? null : datasetId));
      setPagination({ current: 1, pageSize: 5 });
      setSearch('');
      setDiffFilter('all');
    }, []);

    const handleSearchChange = useCallback((value: string) => {
      setSearch(value);
      setPagination((prev) => ({ ...prev, current: 1 }));
    }, []);

    const handleDiffFilterChange = useCallback((filter: 'all' | 'easy' | 'medium' | 'hard') => {
      setDiffFilter(filter);
      setPagination((prev) => ({ ...prev, current: 1 }));
    }, []);

    const handleCreateDataset = useCallback(() => {
      createDatasetCreateModal({
        benchmarkId,
        onSuccess: (dataset) => {
          onRefresh();
          confirmModal({
            cancelText: t('common.later'),
            content: t('dataset.create.importNow'),
            okText: t('dataset.actions.import'),
            onOk: () => {
              createDatasetImportModal({
                datasetId: dataset.id,
                onSuccess: handleRefreshTestCases,
                presetId: dataset.preset,
              });
            },
            title: t('dataset.create.successTitle'),
          });
        },
      });
    }, [benchmarkId, handleRefreshTestCases, onRefresh, t]);

    const handleImportDataset = useCallback(
      (ds: any) => {
        createDatasetImportModal({
          datasetId: ds.id,
          onSuccess: handleRefreshTestCases,
          presetId: ds.metadata?.preset,
        });
      },
      [handleRefreshTestCases],
    );

    const { createRun } = useCreateRun(benchmarkId);
    const handleRunDataset = useCallback(
      (ds: any) => createRun({ id: ds.id, name: ds.name }),
      [createRun],
    );

    const handleDeleteCase = useCallback(
      (testCase: any) => {
        confirmModal({
          content: t('testCase.delete.confirm'),
          okButtonProps: { danger: true },
          okText: t('common.delete'),
          onOk: async () => {
            try {
              await agentEvalService.deleteTestCase(testCase.id);
              toast.success(t('testCase.delete.success'));
              if (expandedDs) await refreshTestCases();
              onRefresh();
            } catch {
              toast.error(t('testCase.delete.error'));
            }
          },
          title: t('common.delete'),
        });
      },
      [expandedDs, onRefresh, refreshTestCases, t],
    );

    return (
      <>
        <Flexbox gap={16}>
          {datasets.length > 0 && (
            <Flexbox horizontal align="center" justify="space-between">
              <Text color={cssVar.colorTextTertiary}>
                {t('benchmark.detail.datasetCount', { count: datasets.length })}
              </Text>
              <Button icon={Plus} size="small" variant="primary" onClick={handleCreateDataset}>
                {t('dataset.actions.addDataset')}
              </Button>
            </Flexbox>
          )}

          {datasetsLoading && datasets.length === 0 ? (
            <Flexbox gap={12}>
              {[1, 2, 3].map((i) => (
                <Block
                  className={stylex.props(loadingStyles.card).className}
                  key={i}
                  variant={'outlined'}
                >
                  <div {...stylex.props(loadingStyles.header)}>
                    <div {...stylex.props(loadingStyles.icon)} />
                    <Flexbox flex={1} gap={8}>
                      <Skeleton height={16} width={120} />
                      <Skeleton height={12} width={200} />
                    </Flexbox>
                    <Skeleton height={36} width={64} />
                    <Skeleton height={28} width={64} />
                  </div>
                </Block>
              ))}
            </Flexbox>
          ) : datasets.length === 0 ? (
            <EmptyState onAddDataset={handleCreateDataset} />
          ) : (
            <Flexbox gap={12}>
              {datasets.map((ds) => {
                const isExpanded = expandedDs === ds.id;
                return (
                  <DatasetCard
                    benchmarkId={benchmarkId}
                    dataset={ds}
                    diffFilter={diffFilter}
                    filteredCases={isExpanded ? filteredCases : []}
                    isExpanded={isExpanded}
                    key={ds.id}
                    loading={isExpanded ? loading : false}
                    pagination={pagination}
                    search={search}
                    total={isExpanded ? total : 0}
                    onDeleteCase={handleDeleteCase}
                    onDiffFilterChange={handleDiffFilterChange}
                    onEdit={(dataset) => createDatasetEditModal({ dataset, onSuccess: onRefresh })}
                    onExpand={() => handleExpand(ds.id)}
                    onImport={() => handleImportDataset(ds)}
                    onPageChange={(page, pageSize) => setPagination({ current: page, pageSize })}
                    onRefresh={onRefresh}
                    onRun={() => handleRunDataset(ds)}
                    onSearchChange={handleSearchChange}
                    onAddCase={() =>
                      createTestCaseCreateModal({
                        datasetId: ds.id,
                        onSuccess: handleRefreshTestCases,
                      })
                    }
                  />
                );
              })}
            </Flexbox>
          )}
        </Flexbox>
      </>
    );
  },
);

export default DatasetsTab;
