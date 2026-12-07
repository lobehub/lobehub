'use client';

import type { GoalNodeStatus } from '@lobechat/types';
import { createStaticStyles, cssVar, cx, Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { Handle, type NodeProps, Position } from '@xyflow/react';
import { FileBox, Info, type LucideIcon, Repeat2, ShieldCheck } from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { TASK_STATUS_VISUALS } from '@/components/ExecutionStatus';
import RunningGlyph from '@/features/Home/components/RunningGlyph';
import { shinyTextStyles } from '@/styles';
import { densityVars } from '@/styles/densityVars';

import type { GoalGraphNodeKind } from '../../Experiments/model';
import AssigneeProfileAvatar from '../AssigneeProfileAvatar';
import { coordinatorNodeTitleKey } from '../coordinatorCopy';
import type { GoalNodeView } from '../goalGraphViewModel';
import { KIND_COLOR, KIND_ICON } from '../shared';
import { TASK_HOLD_VISUALS } from '../taskHold';
import { useElapsed } from '../useElapsed';
import { experimentStatusVisual } from './experimentStatus';

/**
 * A graph card: leading kind icon on a tinted square, title plus a one-line
 * subtitle, a state chip on the top edge, and — for a task — a metric strip
 * (attempts · verifier · artifacts · running clock) so the map answers "who is
 * on it, has it been checked, did it produce anything" without opening a node.
 */

export interface GraphNodeData extends Record<string, unknown> {
  /** A container's status when its node's own does not tell it — an open batch. */
  containerStatus?: GoalNodeStatus;
  dim: boolean;
  /** Called out by the host — a detour on a report chapter's local map. */
  highlighted?: boolean;
  isGate: boolean;
  kind?: GoalGraphNodeKind;
  /** On the path the wrap-up report marked as the one that led to the result. */
  mainline?: boolean;
  memberCount?: number;
  /**
   * Host-authored copy for a card whose role the node alone does not carry — a
   * batch's plan revision or release gate. `chip: null` drops the state chip.
   */
  presentation?: {
    chip?: StateChip | null;
    /** Detail behind an info icon beside the title, e.g. what a gate checks. */
    hint?: ReactNode;
    /** Where the hint opens; beside the card when above would cover its neighbours. */
    hintPlacement?: 'rightTop' | 'top';
    icon?: LucideIcon;
    /** Glyph colours when the card is not its kind — a release gate. */
    palette?: { line: string; soft: string };
    /** Put the state chip at the right of the title instead of a row above it. */
    trailingChip?: boolean;
    subtitle?: ReactNode;
    title?: string;
  };
  running: boolean;
  selected: boolean;
  stale: boolean;
  subtitle: string;
  view: GoalNodeView;
}

const styles = createStaticStyles(({ css }) => ({
  card: css`
    box-sizing: border-box;
    width: 100%;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgContainer};

    transition:
      opacity 0.2s,
      border-color 0.15s;
  `,
  chipText: css`
    font-size: 11px;
    line-height: 16px;
    white-space: nowrap;
  `,
  dim: css`
    opacity: 0.45;
  `,
  statusRow: css`
    display: flex;
    gap: 10px;
    align-items: center;

    padding-block: 10px 0;
    padding-inline: ${densityVars.contentGap};

    font-family: ${cssVar.fontFamilyCode};
    font-variant-numeric: tabular-nums;

    /* The row owns the card's top padding; keep the head snug beneath it. */
    & + div {
      padding-block-start: 6px;
    }
  `,
  gate: css`
    border-color: ${cssVar.colorWarningBorder};
    background: ${cssVar.colorWarningBg};
  `,
  ghost: css`
    border-style: dashed;
  `,
  highlighted: css`
    border-color: ${cssVar.colorWarning};
    border-style: dashed;
    box-shadow: 0 0 0 3px ${cssVar.colorWarningBg};
  `,
  ghostBar: css`
    height: 8px;
    border-radius: 4px;
    background: ${cssVar.colorFillSecondary};
    animation: goal-ghost-pulse 1.6s ease-in-out infinite;

    @keyframes goal-ghost-pulse {
      0%,
      100% {
        opacity: 1;
      }

      50% {
        opacity: 0.4;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      animation: none;
    }
  `,
  glyph: css`
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 30px;
    height: 30px;
    border-radius: ${cssVar.borderRadius};
  `,
  handle: css`
    width: 1px;
    min-width: 0;
    height: 1px;
    min-height: 0;
    border: none;

    opacity: 0;
  `,
  head: css`
    display: flex;
    gap: 10px;
    align-items: flex-start;

    padding-block: 10px;
    padding-inline: ${densityVars.contentGap};
  `,
  human: css`
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;

    width: 16px;
    height: 16px;
    border-radius: 50%;

    font-size: 9px;
    font-weight: 600;
    color: ${cssVar.colorTextTertiary};

    background: ${cssVar.colorFillTertiary};
  `,
  metric: css`
    display: flex;
    gap: 4px;
    align-items: center;
  `,
  metrics: css`
    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;

    padding-block: 6px;
    padding-inline: ${densityVars.contentGap};
    border-block-start: 1px dashed ${cssVar.colorBorderSecondary};

    font-family: ${cssVar.fontFamilyCode};
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: ${cssVar.colorTextTertiary};
  `,
  /* A ring, not a fill: the kind tint and the state chip must stay readable.
     Blue, not `colorPrimary` — the primary is near-black here, so the ring read
     as a heavier version of the plain card border and told nothing apart. The
     cards carry the mainline; the lines between them stay ordinary. */
  mainline: css`
    border-color: ${cssVar.colorInfo};
    box-shadow: 0 0 0 1px ${cssVar.colorInfo};
  `,
  selected: css`
    border-color: ${cssVar.colorPrimaryBorder};
  `,
  stale: css`
    border-color: ${cssVar.colorWarningBorder};
  `,
  subtitle: css`
    overflow: hidden;

    font-size: 11px;
    color: ${cssVar.colorTextTertiary};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  hint: css`
    cursor: help;

    display: inline-flex;

    margin-inline-start: 4px;

    color: ${cssVar.colorTextTertiary};
    vertical-align: -2px;
  `,
  title: css`
    font-size: 13px;
    font-weight: 500;
    line-height: 1.35;
  `,
}));

export interface StateChip {
  color: string;
  /**
   * The task family's status glyph; omitted, running renders the animated ring
   * instead, and `null` renders the text alone.
   */
  icon?: LucideIcon | null;
  text: string;
}

const useStateChip = (data: GraphNodeData): StateChip | null => {
  const { t } = useTranslation('chat');
  const { isGate, running, stale, view } = data;
  const { node } = view;

  if (node.kind === 'experiment')
    return {
      ...experimentStatusVisual(node.status),
      text: t(`goalExperiment.status.${node.status}`),
    };
  if (isGate)
    return {
      color: TASK_STATUS_VISUALS.paused.color,
      icon: TASK_STATUS_VISUALS.paused.icon,
      text: t('goalProcess.tag.needsDecision'),
    };
  if (stale) return { ...TASK_HOLD_VISUALS.stalled, text: t('goalProcess.tag.stalled') };
  if (view.approvalWait)
    return { ...TASK_HOLD_VISUALS.waitingApproval, text: t('goalProcess.tag.waitingApproval') };
  if (view.quotaRetryAt)
    return { ...TASK_HOLD_VISUALS.waitingQuota, text: t('goalProcess.tag.waitingQuota') };
  // Running renders the same animated ring the frontier and home surfaces use.
  if (running)
    return { color: TASK_STATUS_VISUALS.running.color, text: t('goalProcess.node.running') };
  // The goal ended under this run: it was stopped, not still going.
  if (view.halted)
    return {
      color: TASK_STATUS_VISUALS.canceled.color,
      icon: TASK_STATUS_VISUALS.canceled.icon,
      text: t('goalProcess.node.stopped'),
    };
  if (node.kind === 'task' && node.status === 'resolved')
    return {
      color: TASK_STATUS_VISUALS.completed.color,
      icon: TASK_STATUS_VISUALS.completed.icon,
      text: t('goalProcess.node.done'),
    };
  if (node.kind === 'task' && (node.status === 'retired' || node.status === 'rejected'))
    return {
      color: TASK_STATUS_VISUALS.canceled.color,
      icon: TASK_STATUS_VISUALS.canceled.icon,
      text: t('goalProcess.tag.retired'),
    };
  if (node.kind === 'decision' && node.status === 'resolved')
    return {
      color: cssVar.colorTextTertiary,
      icon: TASK_STATUS_VISUALS.completed.icon,
      text: view.humanTouches.length
        ? t('goalProcess.node.decidedByYou')
        : t('goalProcess.node.decidedByAgent'),
    };
  // Every task reads its state in the same top row — a queued one included,
  // so "not dispatched" no longer hides in the metric strip.
  if (node.kind === 'task')
    return {
      color: TASK_STATUS_VISUALS.backlog.color,
      icon: TASK_STATUS_VISUALS.backlog.icon,
      text: node.taskId
        ? t(`goalProcess.nodeStatus.${node.status}` as const)
        : t('goalProcess.node.unassigned'),
    };
  return null;
};

const RunningClock = memo<{ startedAt?: Date }>(({ startedAt }) => {
  const elapsed = useElapsed(startedAt);
  if (!elapsed) return null;
  // Sits right behind the state chip in the status row — no auto margin. The
  // clock is ambient context, so it reads in a light tint, not body color.
  return <span style={{ color: cssVar.colorTextTertiary, fontSize: 11 }}>{elapsed}</span>;
});

RunningClock.displayName = 'GoalGraphRunningClock';

const GraphNodeView = memo<NodeProps>(({ data }) => {
  const { t } = useTranslation('chat');
  const nodeData = data as GraphNodeData;
  const { dim, highlighted, isGate, mainline, running, selected, stale, subtitle, view } = nodeData;
  const { node } = view;
  const stateChip = useStateChip(nodeData);
  const { presentation } = nodeData;
  const chip = presentation && 'chip' in presentation ? presentation.chip : stateChip;
  const kind = nodeData.kind ?? node.kind;
  const palette = nodeData.presentation?.palette ?? KIND_COLOR[kind];
  const isTask = node.kind === 'task';
  const attempts = view.attempts.length;
  // Coordinator-authored node titles are English; recognized ones localize.
  const coordinatorTitleKey = coordinatorNodeTitleKey(view);

  return (
    <div style={{ position: 'relative' }}>
      <Handle
        className={styles.handle}
        isConnectable={false}
        position={Position.Top}
        type={'target'}
      />
      {/* A later round's plan is fed from beside it, by the group the break surfaced in. */}
      <Handle
        className={styles.handle}
        id={'l'}
        isConnectable={false}
        position={Position.Left}
        type={'target'}
      />
      <div
        data-mainline={mainline || undefined}
        className={cx(
          styles.card,
          isGate && styles.gate,
          stale && styles.stale,
          dim && styles.dim,
          highlighted && styles.highlighted,
          selected && styles.selected,
          mainline && styles.mainline,
        )}
      >
        {/* Status reads first: its own top row, left-aligned, with the running
            clock riding right behind it (review: bottom placements read poorly). */}
        {!presentation?.trailingChip && (chip || highlighted || view.humanTouches.length > 0) && (
          <div className={styles.statusRow}>
            {highlighted && (
              <span className={styles.chipText} style={{ color: cssVar.colorWarningText }}>
                {t('goalProcess.result.story.detourTag')}
              </span>
            )}
            {kind === 'experiment' && (
              <span className={styles.chipText} style={{ color: palette.line }}>
                {t('goalExperiment.number', { number: view.seq })}
              </span>
            )}
            {chip && (
              <Flexbox horizontal align={'center'} gap={5}>
                {chip.icon ? (
                  <Icon color={chip.color} icon={chip.icon} size={13} />
                ) : chip.icon === null ? null : (
                  <RunningGlyph size={13} />
                )}
                <span className={styles.chipText} style={{ color: chip.color }}>
                  {chip.text}
                </span>
              </Flexbox>
            )}
            {running && <RunningClock startedAt={view.startedAt} />}
            {view.humanTouches.length > 0 && (
              <Tooltip title={t('goalProcess.node.humanTouched')}>
                <span className={styles.human}>@</span>
              </Tooltip>
            )}
            {/* Top-right corner: who is doing this Task, with their profile on hover. */}
            {isTask && view.assigneeAgentId && (
              <span style={{ display: 'inline-flex', marginInlineStart: 'auto' }}>
                <AssigneeProfileAvatar agentId={view.assigneeAgentId} size={16} />
              </span>
            )}
          </div>
        )}
        <div className={styles.head}>
          <div className={styles.glyph} style={{ background: palette.soft, color: palette.line }}>
            <Icon icon={presentation?.icon ?? KIND_ICON[kind]} size={16} />
          </div>
          <Flexbox gap={2} style={{ flex: 1, minWidth: 0 }}>
            <span className={styles.title}>
              {presentation?.title ??
                (coordinatorTitleKey ? t(coordinatorTitleKey as any) : node.title)}
              {presentation?.hint && (
                <Tooltip placement={presentation.hintPlacement} title={presentation.hint}>
                  <span data-hint className={cx('nodrag', styles.hint)} role="img">
                    <Icon icon={Info} size={13} />
                  </span>
                </Tooltip>
              )}
            </span>
            {(presentation?.subtitle ?? subtitle) && (
              <span className={styles.subtitle}>{presentation?.subtitle ?? subtitle}</span>
            )}
          </Flexbox>
          {presentation?.trailingChip && chip && (
            <Flexbox horizontal align={'center'} gap={5} style={{ flex: 'none' }}>
              {chip.icon && <Icon color={chip.color} icon={chip.icon} size={13} />}
              <span className={styles.chipText} style={{ color: chip.color }}>
                {chip.text}
              </span>
            </Flexbox>
          )}
        </div>
        {node.kind === 'experiment' && (
          <div className={styles.metrics}>
            {t('goalExperiment.members', { count: nodeData.memberCount ?? 0 })} ·{' '}
            {t('goalExperiment.enter')}
          </div>
        )}
        {isTask && (
          <div className={styles.metrics}>
            {/* This Task carries its own verifier. Icon only — the word added
                nothing the hover hint doesn't say better. */}
            {node.taskId && (
              <Tooltip title={t('goalProcess.node.verifierTooltip')}>
                <span className={styles.metric}>
                  <Icon icon={ShieldCheck} size={13} />
                </span>
              </Tooltip>
            )}
            <Tooltip title={t('goalProcess.node.attemptsTooltip', { count: attempts })}>
              <span className={styles.metric}>
                <Icon icon={Repeat2} size={13} />
                {attempts}
              </span>
            </Tooltip>
            {view.artifacts.length > 0 && (
              <Tooltip
                title={t('goalProcess.node.artifactsTooltip', { count: view.artifacts.length })}
              >
                <span className={styles.metric}>
                  <Icon icon={FileBox} size={13} />
                  {view.artifacts.length}
                </span>
              </Tooltip>
            )}
          </div>
        )}
      </div>
      <Handle
        className={styles.handle}
        isConnectable={false}
        position={Position.Bottom}
        type={'source'}
      />
    </div>
  );
});

GraphNodeView.displayName = 'GoalGraphNodeView';

/**
 * A placeholder card shown while the coordinator is still decomposing the goal:
 * same silhouette as a task node, dashed and pulsing, so the map promises the
 * structure that is about to arrive instead of sitting empty.
 */
export const GhostNodeView = memo(() => {
  const { t } = useTranslation('chat');
  return (
    <div style={{ position: 'relative' }}>
      <Handle
        className={styles.handle}
        isConnectable={false}
        position={Position.Top}
        type={'target'}
      />
      <div className={cx(styles.card, styles.ghost)}>
        <div className={styles.head}>
          <div
            className={styles.glyph}
            style={{ background: KIND_COLOR.task.soft, color: KIND_COLOR.task.line }}
          >
            <Icon icon={KIND_ICON.task} size={16} />
          </div>
          <Flexbox gap={7} style={{ flex: 1, minWidth: 0, paddingBlockStart: 1 }}>
            <span className={cx(styles.title, shinyTextStyles.shinyText)}>
              {t('goalProcess.node.generating')}
            </span>
            <span className={styles.ghostBar} style={{ width: '84%' }} />
            <span className={styles.ghostBar} style={{ width: '56%' }} />
          </Flexbox>
        </div>
      </div>
    </div>
  );
});

GhostNodeView.displayName = 'GoalGraphGhostNodeView';

export default GraphNodeView;
