'use client';

import type { EvalThreadResult } from '@lobechat/types';
import { formatCost, formatShortenNumber } from '@lobechat/utils';
import {
  ActionIcon,
  Badge,
  Flexbox,
  Icon,
  Input,
  Select,
  Table,
  type TableColumn,
  Tag,
  Tooltip,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Footprints, Play, RotateCcw, SearchIcon } from 'lucide-react';
import { memo, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import SegmentBar from '@/routes/(main)/eval/features/SegmentBar';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { getResumeTarget } from '../resumeTarget';

const styles = stylex.create({
  badgeText: {
    color: cssVar.colorTextSecondary,
  },
  caseLink: {
    color: { 'default': 'inherit', ':hover': cssVar.colorPrimary },
    textDecoration: 'none',
  },
  durationSub: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextTertiary,
  },
  chip: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '4px',
    paddingInline: '10px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '999px',
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
    transition: {
      'default': 'border-color 0.15s ease, background 0.15s ease',
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '1px' },
  },
  // .chip:hover outranks .chipActive in the original, so hover keeps its fill.
  chipActive: {
    borderColor: cssVar.colorText,
    color: cssVar.colorText,
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillTertiary },
  },
  chipCount: {
    fontFamily: cssVar.fontFamilyCode,
    fontWeight: 600,
  },
  chipDot: {
    display: 'inline-block',
    width: '8px',
    height: '8px',
    borderRadius: '999px',
  },
  filterBar: {
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-space2xl'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  summaryBar: {
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: densityTokens['--lobe-density-space2xl'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  summaryLabel: {
    fontSize: cssVar.fontSizeSM,
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  indexCell: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextTertiary,
  },
  monoCell: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: cssVar.fontSizeSM,
    color: cssVar.colorTextSecondary,
  },
  threadDot: {
    display: 'inline-block',
    width: '8px',
    height: '8px',
    borderRadius: '999px',
  },
});

interface CaseResultsTableProps {
  benchmarkId: string;
  k?: number;
  onResumeCase?: (testCaseId: string, threadId?: string) => Promise<void>;
  onRetryCase?: (testCaseId: string) => Promise<void>;
  results: any[];
  runId: string;
  runStatus?: string;
}

const BadgeText = memo<{ children: string }>(({ children }) => (
  <span {...stylex.props(styles.badgeText)}>{children}</span>
));

const StatusBadge = memo<{ record: any }>(({ record }) => {
  const { t } = useTranslation('eval');
  const status: string | null | undefined = record.status;

  // return <div>{status}</div>;

  if (!status || status === 'pending')
    return <Badge status="default" text={<BadgeText>{t('run.status.pending')}</BadgeText>} />;

  if (status === 'running')
    return <Badge status="processing" text={<BadgeText>{t('run.status.running')}</BadgeText>} />;

  if (status === 'passed') return <Tag color="green">{t('table.filter.passed')}</Tag>;

  if (status === 'failed') return <Tag color="red">{t('table.filter.failed')}</Tag>;

  if (status === 'error') {
    const errorMsg = record.evalResult?.error;
    const badge = <Badge color="orange" text={<BadgeText>{t('table.filter.error')}</BadgeText>} />;
    return errorMsg ? <Tooltip title={errorMsg}>{badge}</Tooltip> : badge;
  }

  if (status === 'timeout')
    return <Badge color="orange" text={<BadgeText>{t('run.status.timeout')}</BadgeText>} />;

  if (status === 'external') {
    const badge = <Badge color="purple" text={<BadgeText>{t('run.status.external')}</BadgeText>} />;
    return <Tooltip title={t('run.status.external.tooltip')}>{badge}</Tooltip>;
  }

  if (status === 'completed') {
    // 'completed' means run finished + evaluation finished, does not mean the result necessarily passed
    const badge = <Badge color="blue" text={<BadgeText>{t('run.status.completed')}</BadgeText>} />;
    return <Tooltip title={t('run.status.completed.tooltip')}>{badge}</Tooltip>;
  }

  return <Badge status="default" text={<BadgeText>{status}</BadgeText>} />;
});

/**
 * K dots for thread pass/fail: green=passed, red=failed, orange=error, gray=pending
 */
const ThreadDots = memo<{ threads: EvalThreadResult[] }>(({ threads }) => (
  <Flexbox horizontal align="center" gap={4}>
    {threads.map((thread) => {
      let color: string = cssVar.colorTextTertiary;

      if (thread.status === 'running') {
        color = cssVar.colorPrimary;
      } else if (thread.status === 'error') {
        color = cssVar.colorError;
      } else if (thread.passed === true) {
        color = cssVar.colorSuccess;
      } else if (thread.passed === false) {
        color = cssVar.colorError;
      }

      if (thread.status === 'external') {
        color = cssVar.colorWarning;
      }

      if (thread.status === 'completed') {
        color = cssVar.colorPrimary;
      }

      const label = thread.error
        ? 'error'
        : thread.status === 'error'
          ? 'error'
          : thread.status === 'running'
            ? 'running'
            : thread.passed === true
              ? 'passed'
              : thread.passed === false && thread.status !== 'completed'
                ? 'failed'
                : thread.status === 'external'
                  ? 'Awaiting for external evaluation'
                  : thread.status === 'completed'
                    ? 'completed'
                    : 'pending';

      return (
        <Tooltip key={thread.threadId} title={label}>
          <span {...sx(styles.threadDot, { backgroundColor: color })} />
        </Tooltip>
      );
    })}
  </Flexbox>
));

const DurationCell = memo<{ ms: number }>(({ ms }) => {
  const sec = ms / 1000;
  if (sec < 60) {
    return <span {...stylex.props(styles.monoCell)}>{sec.toFixed(1)}s</span>;
  }
  const min = Math.floor(sec / 60);
  const remSec = Math.floor(sec % 60);
  return (
    <Flexbox gap={2}>
      <span {...stylex.props(styles.monoCell)}>
        {min}m {remSec}s
      </span>
      <span {...stylex.props(styles.durationSub)}>{sec.toFixed(1)}s</span>
    </Flexbox>
  );
});

const RunningTimer = memo<{ startTime: string }>(({ startTime }) => {
  const [elapsed, setElapsed] = useState(() => Date.now() - new Date(startTime).getTime());

  useEffect(() => {
    const timer = setInterval(() => {
      setElapsed(Date.now() - new Date(startTime).getTime());
    }, 100);
    return () => clearInterval(timer);
  }, [startTime]);

  return <DurationCell ms={elapsed} />;
});

const RETRYABLE_STATUSES = new Set(['error', 'failed', 'timeout']);
const FINISHED_RUN_STATUSES = new Set(['completed', 'failed', 'aborted']);
const CaseResultsTable = memo<CaseResultsTableProps>(
  ({ results, benchmarkId, runId, k = 1, onRetryCase, onResumeCase, runStatus }) => {
    const { t } = useTranslation('eval');
    const [searchText, setSearchText] = useState('');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [pageSize, setPageSize] = useState(20);
    const [retryingCaseId, setRetryingCaseId] = useState<string | null>(null);
    const [resumingCaseId, setResumingCaseId] = useState<string | null>(null);

    const isMultiK = k > 1;
    const canRetryCase = !!onRetryCase && !!runStatus && FINISHED_RUN_STATUSES.has(runStatus);
    const canResumeCase = !!onResumeCase;

    const filteredResults = useMemo(() => {
      let filtered = results;
      if (searchText) {
        filtered = filtered.filter((r: any) =>
          r.testCase?.content?.input?.toLowerCase().includes(searchText.toLowerCase()),
        );
      }
      if (statusFilter !== 'all') {
        if (statusFilter === 'pending') {
          filtered = filtered.filter((r: any) => !r.status || r.status === 'pending');
        } else if (statusFilter === 'running') {
          filtered = filtered.filter((r: any) => r.status === 'running');
        } else {
          filtered = filtered.filter((r: any) => r.status === statusFilter);
        }
      }
      return filtered;
    }, [results, searchText, statusFilter]);

    // Status distribution across all results — drives the summary SegmentBar + filter chips.
    const distribution = useMemo(() => {
      let passed = 0;
      let failed = 0;
      let error = 0;
      let pending = 0;
      for (const r of results) {
        const status: string | undefined = r.status;
        if (status === 'passed') passed++;
        else if (status === 'failed') failed++;
        else if (status === 'error' || status === 'timeout') error++;
        else if (!status || status === 'pending' || status === 'running') pending++;
      }
      return { error, failed, passed, pending };
    }, [results]);

    const statusChips = [
      {
        color: cssVar.colorSuccess,
        count: distribution.passed,
        label: t('table.filter.passed'),
        value: 'passed',
      },
      {
        color: cssVar.colorError,
        count: distribution.failed,
        label: t('table.filter.failed'),
        value: 'failed',
      },
      {
        color: cssVar.colorWarning,
        count: distribution.error,
        label: t('table.filter.error'),
        value: 'error',
      },
      {
        color: cssVar.colorTextQuaternary,
        count: distribution.pending,
        label: t('run.status.pending'),
        value: 'pending',
      },
    ];

    const segments = [
      { color: cssVar.colorSuccess, value: distribution.passed },
      { color: cssVar.colorError, value: distribution.failed },
      { color: cssVar.colorWarning, value: distribution.error },
      { color: cssVar.colorTextQuaternary, value: distribution.pending },
    ];

    const columns: TableColumn<any>[] = useMemo(() => {
      const cols: TableColumn<any>[] = [
        {
          key: 'index',
          render: (_: any, record: any, index: number) => (
            <span {...stylex.props(styles.indexCell)}>
              {record.testCase?.sortOrder ?? index + 1}
            </span>
          ),
          title: '#',
          width: 48,
        },
        {
          key: 'input',
          render: (_: any, record: any) => (
            <WorkspaceLink
              {...stylex.props(styles.caseLink)}
              to={`/eval/bench/${benchmarkId}/runs/${runId}/cases/${record.testCaseId}`}
            >
              {record.testCase?.content?.input}
            </WorkspaceLink>
          ),
          title: t('table.columns.input'),
        },
      ];

      if (isMultiK) {
        cols.push(
          {
            key: 'threads',
            render: (_: any, record: any) => {
              const threads: any[] = record.evalResult?.threads;
              if (!threads?.length) return <StatusBadge record={record} />;
              return <ThreadDots threads={threads} />;
            },
            title: t('table.columns.status'),
            width: 60 + k * 12,
          },
          {
            key: 'passAtK',
            render: (_: any, record: any) => {
              const passAtK = record.evalResult?.passAtK;
              const passAllK = record.evalResult?.passAllK;
              const hasAtK = passAtK !== undefined && passAtK !== null;
              const hasAllK = passAllK !== undefined && passAllK !== null;
              if (!hasAtK && !hasAllK) return '-';
              return (
                <Flexbox gap={2}>
                  {hasAtK &&
                    (passAtK ? (
                      <Tag color="green">{t('table.filter.passed')}</Tag>
                    ) : (
                      <Tag color="red">{t('table.filter.failed')}</Tag>
                    ))}
                  {hasAllK && (
                    <span {...stylex.props(styles.durationSub)}>
                      ^{k}: {passAllK ? t('table.filter.passed') : t('table.filter.failed')}
                    </span>
                  )}
                </Flexbox>
              );
            },
            title: `pass@${k}`,
            width: 110,
          },
        );
      } else {
        cols.push({
          key: 'status',
          render: (_: any, record: any) => <StatusBadge record={record} />,
          title: t('table.columns.status'),
          width: 100,
        });
      }

      cols.push(
        {
          key: 'duration',
          render: (_: any, record: any) => {
            const duration = record.evalResult?.duration;
            if (duration !== undefined && duration !== null) {
              return <DurationCell ms={duration} />;
            }
            if (record.status === 'running' && record.createdAt) {
              return <RunningTimer startTime={record.createdAt} />;
            }
            return '-';
          },
          sortDirections: ['descend', 'ascend'],
          sorter: (a: any, b: any) => (a.evalResult?.duration ?? 0) - (b.evalResult?.duration ?? 0),
          title: t('table.columns.duration'),
          width: 100,
        },
        {
          key: 'steps',
          render: (_: any, record: any) => {
            const rawSteps = record.evalResult?.steps;
            if (rawSteps === undefined || rawSteps === null) return '-';
            const rawLlm = record.evalResult?.llmCalls;
            const rawTool = record.evalResult?.toolCalls;
            const steps = rawSteps;
            const llmCalls = rawLlm != null ? rawLlm : undefined;
            const toolCalls = rawTool != null ? rawTool : undefined;
            const hasDetail = llmCalls !== undefined || toolCalls !== undefined;
            return (
              <Flexbox gap={2}>
                <Flexbox horizontal align="center" gap={4} style={{ fontSize: cssVar.fontSizeSM }}>
                  <Icon icon={Footprints} style={{ opacity: 0.5 }} />
                  <span {...stylex.props(styles.monoCell)}>{steps}</span>
                </Flexbox>
                {hasDetail && (
                  <span {...stylex.props(styles.durationSub)}>
                    {llmCalls ?? 0} llm / {toolCalls ?? 0} tool
                  </span>
                )}
              </Flexbox>
            );
          },
          sortDirections: ['descend', 'ascend'],
          sorter: (a: any, b: any) => (a.evalResult?.steps ?? 0) - (b.evalResult?.steps ?? 0),
          title: t('table.columns.steps'),
          width: 120,
        },
        {
          key: 'cost',
          render: (_: any, record: any) => {
            const cost = record.evalResult?.cost;
            const tokens = record.evalResult?.tokens;
            const hasCost = cost !== undefined && cost !== null;
            const hasTokens = tokens !== undefined && tokens !== null;
            if (!hasCost && !hasTokens) return '-';
            return (
              <Flexbox gap={2}>
                {hasCost && <span {...stylex.props(styles.monoCell)}>${formatCost(cost)}</span>}
                {hasTokens && (
                  <span {...stylex.props(styles.durationSub)}>
                    {formatShortenNumber(tokens)} tokens
                  </span>
                )}
              </Flexbox>
            );
          },
          sortDirections: ['descend', 'ascend'],
          sorter: (a: any, b: any) => (a.evalResult?.cost ?? 0) - (b.evalResult?.cost ?? 0),
          title: t('table.columns.cost'),
          width: 120,
        },
      );

      // Total cost column at the end when K > 1
      if (isMultiK) {
        cols.push({
          key: 'totalCost',
          render: (_: any, record: any) => {
            const cost = record.evalResult?.totalCost;
            const tokens = record.evalResult?.totalTokens;
            const hasCost = cost !== undefined && cost !== null;
            const hasTokens = tokens !== undefined && tokens !== null;
            if (!hasCost && !hasTokens) return '-';
            return (
              <Flexbox gap={2}>
                {hasCost && <span {...stylex.props(styles.monoCell)}>${formatCost(cost)}</span>}
                {hasTokens && (
                  <span {...stylex.props(styles.durationSub)}>
                    {formatShortenNumber(tokens)} tokens
                  </span>
                )}
              </Flexbox>
            );
          },
          sortDirections: ['descend', 'ascend'],
          sorter: (a: any, b: any) =>
            (a.evalResult?.totalCost ?? 0) - (b.evalResult?.totalCost ?? 0),
          title: t('table.columns.totalCost'),
          width: 120,
        });
      }

      if (canRetryCase || canResumeCase) {
        cols.push({
          key: 'actions',
          render: (_: any, record: any) => {
            const showRetry = canRetryCase && RETRYABLE_STATUSES.has(record.status);
            const resumeTarget = getResumeTarget(record, k);
            const showResume = canResumeCase && !!resumeTarget;
            if (!showRetry && !showResume) return null;
            const isRetrying = retryingCaseId === record.testCaseId;
            const isResuming = resumingCaseId === record.testCaseId;
            return (
              <Flexbox horizontal gap={4}>
                {showRetry && (
                  <Tooltip title={t('run.actions.retryCase')}>
                    <ActionIcon
                      icon={RotateCcw}
                      loading={isRetrying}
                      size="small"
                      onClick={async () => {
                        setRetryingCaseId(record.testCaseId);
                        try {
                          await onRetryCase!(record.testCaseId);
                        } finally {
                          setRetryingCaseId(null);
                        }
                      }}
                    />
                  </Tooltip>
                )}
                {showResume && (
                  <Tooltip title={t('run.actions.resumeCase')}>
                    <ActionIcon
                      icon={Play}
                      loading={isResuming}
                      size="small"
                      onClick={async () => {
                        setResumingCaseId(record.testCaseId);
                        try {
                          await onResumeCase!(record.testCaseId, resumeTarget?.threadId);
                        } finally {
                          setResumingCaseId(null);
                        }
                      }}
                    />
                  </Tooltip>
                )}
              </Flexbox>
            );
          },
          title: '',
          width: 80,
        });
      }

      return cols;
    }, [
      benchmarkId,
      runId,
      t,
      isMultiK,
      k,
      canRetryCase,
      canResumeCase,
      retryingCaseId,
      resumingCaseId,
      onRetryCase,
      onResumeCase,
    ]);

    return (
      <Flexbox gap={0}>
        {/* Status distribution summary — outcome at a glance + quick filter chips */}
        <Flexbox className={stylex.props(styles.summaryBar).className} gap={12}>
          <span {...stylex.props(styles.summaryLabel)}>{t('table.columns.status')}</span>
          <SegmentBar segments={segments} />
          <Flexbox horizontal gap={8} wrap="wrap">
            {statusChips.map((chip) => {
              const isActive = statusFilter === chip.value;
              return (
                <span
                  {...stylex.props(styles.chip, isActive && styles.chipActive)}
                  key={chip.value}
                  role={'button'}
                  tabIndex={0}
                  onClick={() => setStatusFilter(isActive ? 'all' : chip.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setStatusFilter(isActive ? 'all' : chip.value);
                    }
                  }}
                >
                  <span {...sx(styles.chipDot, { backgroundColor: chip.color })} />
                  {chip.label}
                  <span {...stylex.props(styles.chipCount)}>{chip.count}</span>
                </span>
              );
            })}
          </Flexbox>
        </Flexbox>

        {/* Filters */}
        <Flexbox
          horizontal
          align="center"
          className={stylex.props(styles.filterBar).className}
          gap={8}
        >
          <Input
            allowClear
            placeholder={t('table.search.placeholder')}
            prefix={<Icon icon={SearchIcon} />}
            style={{ width: 240 }}
            onChange={(e) => setSearchText(e.target.value)}
          />
          <Select
            style={{ width: 120 }}
            value={statusFilter}
            options={[
              { label: t('table.filter.all'), value: 'all' },
              { label: t('table.filter.passed'), value: 'passed' },
              { label: t('table.filter.failed'), value: 'failed' },
              { label: t('table.filter.error'), value: 'error' },
              { label: t('table.filter.running'), value: 'running' },
              { label: t('run.status.pending'), value: 'pending' },
              { label: t('run.status.external'), value: 'external' },
              { label: t('run.status.completed'), value: 'completed' },
            ]}
            onChange={setStatusFilter}
          />
          <span style={{ color: cssVar.colorTextTertiary, fontSize: 12, whiteSpace: 'nowrap' }}>
            {t('table.total', { count: filteredResults.length })}
          </span>
        </Flexbox>
        <Table
          columns={columns}
          dataSource={filteredResults}
          rowKey="testCaseId"
          size="small"
          pagination={{
            pageSize,
            showSizeChanger: true,
            onShowSizeChange: (_, size) => setPageSize(size),
          }}
        />
      </Flexbox>
    );
  },
);

export default CaseResultsTable;
