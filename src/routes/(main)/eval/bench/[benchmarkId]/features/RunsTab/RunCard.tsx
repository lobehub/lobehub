import type { AgentEvalRunListItem } from '@lobechat/types';
import {
  confirmModal,
  createStaticStyles,
  cssVar,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  toast,
} from '@lobehub/ui';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Ellipsis,
  Pencil,
  Play,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { Fragment, memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useEvalStore } from '@/store/eval';
import { useDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import SegmentBar from '../../../../features/SegmentBar';
import StatusBadge from '../../../../features/StatusBadge';
import { formatDuration } from '../../../../utils';

const styles = createStaticStyles(({ css }) => ({
  arrowIcon: css`
    flex-shrink: 0;
    color: ${cssVar.colorTextTertiary};
    transition: transform 0.15s ease;

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  card: css`
    padding: ${densityVars.space2xl};
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};

    transition:
      border-color 0.15s ease,
      background 0.15s ease;

    &:hover {
      border-color: ${cssVar.colorBorder};
    }

    &:hover .run-card-arrow {
      transform: translateX(2px);
      color: ${cssVar.colorText};
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;

      &:hover .run-card-arrow {
        transform: none;
      }
    }
  `,
  cardLink: css`
    text-decoration: none;
  `,
  dropdownTrigger: css`
    cursor: pointer;

    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: 28px;
    height: 28px;
    border-radius: ${cssVar.borderRadiusSM};

    color: ${cssVar.colorTextTertiary};

    transition:
      color 0.15s ease,
      background 0.15s ease;

    &:hover {
      color: ${cssVar.colorText};
      background: ${cssVar.colorFillSecondary};
    }

    &:focus-visible {
      outline: 2px solid ${cssVar.colorPrimary};
      outline-offset: -1px;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  // Tonal hero band carrying the headline outcome — the first thing the eye lands on.
  hero: css`
    padding: ${densityVars.cardPadding};
    border-radius: ${cssVar.borderRadius};
    background: ${cssVar.colorFillQuaternary};
  `,
  heroValue: css`
    font-family: ${cssVar.fontFamilyCode};
    font-size: ${cssVar.fontSizeHeading2};
    font-weight: 600;
    line-height: 1;
    color: ${cssVar.colorText};
  `,
  meta: css`
    font-size: ${cssVar.fontSizeSM};
    color: ${cssVar.colorTextTertiary};
  `,
  metaHighlight: css`
    font-size: ${cssVar.fontSizeSM};
    color: ${cssVar.colorTextSecondary};
  `,
  monoText: css`
    font-family: ${cssVar.fontFamilyCode};
  `,
  name: css`
    overflow: hidden;

    font-size: ${cssVar.fontSizeLG};
    font-weight: 600;
    color: ${cssVar.colorText};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  progressFill: css`
    height: 100%;
    border-radius: 999px;
    background: ${cssVar.colorPrimary};
    transition: width 0.3s ease;

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
  progressTrack: css`
    overflow: hidden;

    width: 100%;
    height: 8px;
    border-radius: 999px;

    background: ${cssVar.colorFillSecondary};
  `,
  separator: css`
    color: ${cssVar.colorBorderSecondary};
  `,
  stat: css`
    display: inline-flex;
    gap: 4px;
    align-items: center;
    font-size: ${cssVar.fontSizeSM};
  `,
  statError: css`
    color: ${cssVar.colorError};
  `,
  statSuccess: css`
    color: ${cssVar.colorSuccess};
  `,
  statWarning: css`
    color: ${cssVar.colorWarning};
  `,
  unit: css`
    font-size: ${cssVar.fontSizeSM};
    color: ${cssVar.colorTextTertiary};
  `,
}));

interface RunCardProps {
  benchmarkId: string;
  /** A note shown beside the status, e.g. how many of the set's cases the run picked. */
  note?: string;
  onEdit?: (run: AgentEvalRunListItem) => void;
  onRefresh?: () => Promise<void>;
  run: AgentEvalRunListItem;
}

const RunCard = memo<RunCardProps>(({ benchmarkId, run, note, onRefresh, onEdit }) => {
  const { t } = useTranslation('eval');

  const deleteRun = useEvalStore((s) => s.deleteRun);
  const startRun = useEvalStore((s) => s.startRun);
  const abortRun = useEvalStore((s) => s.abortRun);
  const { tokens } = useDensity();

  const metrics = run.metrics;
  const totalCases = metrics?.totalCases ?? 0;
  const passedCases = metrics?.passedCases ?? 0;
  const failedCases = metrics?.failedCases ?? 0;
  const errorCases = metrics?.errorCases ?? 0;
  const completedCases = passedCases + failedCases + errorCases;
  const progress = totalCases > 0 ? (completedCases / totalCases) * 100 : 0;
  const passRate = metrics?.passRate != null ? metrics.passRate * 100 : 0;
  const hasStats = (run.status === 'completed' || run.status === 'running') && completedCases > 0;
  const canStart = run.status === 'idle' || run.status === 'failed' || run.status === 'aborted';
  const isActive = run.status === 'running' || run.status === 'pending';
  const showProgress = totalCases > 0 && run.status !== 'completed';

  const formatDate = (date?: Date | string) => {
    if (!date) return '';
    const d = date instanceof Date ? date : new Date(date);
    return d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
  };

  const handleStart = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    confirmModal({
      content: t('run.actions.start.confirm'),
      okText: t('run.actions.start'),
      onOk: async () => {
        try {
          await startRun(run.id, run.status !== 'idle');
          await onRefresh?.();
        } catch (error: any) {
          toast.error(error?.message || 'Failed to start run');
        }
      },
      title: t('run.actions.start'),
    });
  };

  const handleAbort = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    confirmModal({
      content: t('run.actions.abort.confirm'),
      okText: t('run.actions.abort'),
      okButtonProps: { danger: true },
      onOk: async () => {
        await abortRun(run.id);
        await onRefresh?.();
      },
      title: t('run.actions.abort'),
    });
  };

  const handleDelete = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    confirmModal({
      content: t('run.actions.delete.confirm'),
      okButtonProps: { danger: true },
      okText: t('run.actions.delete'),
      onOk: async () => {
        await deleteRun(run.id);
        await onRefresh?.();
      },
      title: t('run.actions.delete'),
    });
  };

  const handleEdit = (e?: React.MouseEvent) => {
    e?.preventDefault();
    e?.stopPropagation();
    onEdit?.(run);
  };

  const menuItems: DropdownItem[] = [
    ...(canStart
      ? [
          {
            icon: <Play size="1em" />,
            key: 'start',
            label: t('run.actions.start'),
            onClick: ({ domEvent }: any) => handleStart(domEvent),
          },
          { type: 'divider' as const },
        ]
      : []),
    {
      icon: <Pencil size="1em" />,
      key: 'edit',
      label: t('run.actions.edit'),
      onClick: ({ domEvent }: any) => handleEdit(domEvent),
    },
    ...(isActive
      ? [
          {
            danger: true,
            icon: <Square size="1em" />,
            key: 'abort',
            label: t('run.actions.abort'),
            onClick: ({ domEvent }: any) => handleAbort(domEvent),
          },
        ]
      : []),
    { type: 'divider' as const },
    {
      danger: true,
      icon: <Trash2 size="1em" />,
      key: 'delete',
      label: t('run.actions.delete'),
      onClick: ({ domEvent }: any) => handleDelete(domEvent),
    },
  ];

  const metaParts = [
    run.createdAt && { text: formatDate(run.createdAt) },
    run.datasetName && { text: run.datasetName },
    run.targetAgent?.title && { text: run.targetAgent.title },
    run.targetAgent?.model && {
      className: styles.monoText,
      text: run.targetAgent.model,
    },
    metrics?.duration != null && {
      className: styles.metaHighlight,
      text: formatDuration(metrics.duration),
    },
    metrics?.totalCost != null && {
      className: styles.metaHighlight,
      text: `$${metrics.totalCost.toFixed(2)}`,
    },
  ].filter((item): item is { className?: string; text: string } => Boolean(item));

  return (
    <WorkspaceLink className={styles.cardLink} to={`/eval/bench/${benchmarkId}/runs/${run.id}`}>
      <Flexbox className={styles.card} gap={tokens.sectionGap}>
        {/* Identity row */}
        <Flexbox horizontal align="flex-start" gap={12} justify="space-between">
          <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
            <Flexbox horizontal align="center" gap={8}>
              <span className={styles.name}>{run.name}</span>
              <StatusBadge status={run.status} />
              {note && <span className={styles.metaHighlight}>{note}</span>}
            </Flexbox>
            {metaParts.length > 0 && (
              <Flexbox horizontal align="center" className={styles.meta} gap={4} wrap="wrap">
                {metaParts.map((item, i) => (
                  <Fragment key={i}>
                    {i > 0 && <span className={styles.separator}>/</span>}
                    <span className={item.className}>{item.text}</span>
                  </Fragment>
                ))}
              </Flexbox>
            )}
          </Flexbox>
          <Flexbox horizontal align="center" gap={4} style={{ flexShrink: 0 }}>
            <DropdownMenu items={menuItems} placement="bottomRight">
              <span
                className={styles.dropdownTrigger}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                }}
              >
                <Ellipsis size={ICON_SIZE.md} />
              </span>
            </DropdownMenu>
            <Icon
              className={`${styles.arrowIcon} run-card-arrow`}
              icon={ArrowRight}
              size={ICON_SIZE.md}
            />
          </Flexbox>
        </Flexbox>

        {/* Outcome hero — pass-rate headline + breakdown, or live progress */}
        {showProgress ? (
          <Flexbox className={styles.hero} gap={10}>
            <Flexbox horizontal align="center" justify="space-between">
              <span className={styles.meta}>
                {completedCases}/{totalCases}
              </span>
              <span className={styles.metaHighlight}>{progress.toFixed(0)}%</span>
            </Flexbox>
            <div className={styles.progressTrack}>
              <div className={styles.progressFill} style={{ width: `${progress}%` }} />
            </div>
          </Flexbox>
        ) : hasStats ? (
          <Flexbox className={styles.hero} gap={12}>
            <Flexbox horizontal align="flex-end" gap={16} justify="space-between">
              <Flexbox gap={4}>
                <Flexbox horizontal align="baseline" gap={6}>
                  <span className={styles.heroValue}>{passRate.toFixed(0)}%</span>
                  <span className={styles.unit}>{t('run.metrics.passRate')}</span>
                </Flexbox>
              </Flexbox>
              <Flexbox horizontal align="center" gap={12}>
                <span className={`${styles.stat} ${styles.statSuccess}`}>
                  <Icon icon={CheckCircle2} />
                  {passedCases}
                </span>
                <span className={`${styles.stat} ${styles.statError}`}>
                  <Icon icon={XCircle} />
                  {failedCases}
                </span>
                {errorCases > 0 && (
                  <span className={`${styles.stat} ${styles.statWarning}`}>
                    <Icon icon={AlertTriangle} />
                    {errorCases}
                  </span>
                )}
              </Flexbox>
            </Flexbox>
            <SegmentBar
              segments={[
                { color: cssVar.colorSuccess, value: passedCases },
                { color: cssVar.colorError, value: failedCases },
                { color: cssVar.colorWarning, value: errorCases },
              ]}
            />
          </Flexbox>
        ) : null}
      </Flexbox>
    </WorkspaceLink>
  );
});

export default RunCard;
