'use client';

import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import { Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowDownIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PencilIcon,
} from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';

const NARROW = '@container (max-width: 580px)';
const flow = stylex.keyframes({ to: { strokeDashoffset: -8 } });

const styles = stylex.create({
  agent: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    maxInlineSize: '100%',
  },
  branch: {
    minInlineSize: 0,
    paddingBlock: '8px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
  },
  branches: {
    display: 'grid',
    gap: '8px',
    minInlineSize: 0,
    marginInlineStart: { default: 0, [NARROW]: '32px' },
  },
  connector: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    paddingBlock: '4px',
    paddingInlineStart: '20px',
    fontSize: '12px',
    lineHeight: 1.4,
    color: cssVar.colorTextTertiary,
  },
  connectorIcon: {
    flex: 'none',
    color: cssVar.colorTextQuaternary,
  },
  connectorLine: {
    inlineSize: '1px',
    blockSize: '14px',
    backgroundColor: cssVar.colorBorder,
  },
  connectorLinePaused: {
    backgroundColor: 'transparent',
    borderInlineStartWidth: '1px',
    borderInlineStartStyle: 'dashed',
    borderInlineStartColor: cssVar.colorBorder,
  },
  container: { containerType: 'inline-size', minInlineSize: 0 },
  delivered: { stroke: cssVar.colorSuccess },
  diagram: {
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(176px, 25%) minmax(0, 1fr)',
      [NARROW]: 'minmax(0, 1fr)',
    },
    alignItems: 'center',
    gap: { default: '48px', [NARROW]: '16px' },
  },
  flowColumn: {
    display: 'flex',
    flexDirection: 'column',
    minInlineSize: 0,
  },
  flowEntry: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
    minInlineSize: 0,
    paddingBlock: '12px',
    paddingInline: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
  },
  flowEntryButton: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    inlineSize: '100%',
    minInlineSize: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    font: 'inherit',
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
    textAlign: 'start',
    backgroundColor: 'transparent',
  },
  flowEntryStatic: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '12px',
    minInlineSize: 0,
  },
  flowing: {
    strokeDasharray: '4 4',
    animationName: { 'default': flow, '@media (prefers-reduced-motion: reduce)': 'none' },
    animationDuration: '300ms',
    animationTimingFunction: 'linear',
    animationIterationCount: 'infinite',
  },
  label: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  muted: { fontSize: '12px', color: cssVar.colorTextSecondary },
  mutedHint: {
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  node: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    justifyContent: 'center',
    gap: '8px',
    minInlineSize: 0,
    padding: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadiusLG,
    fontFamily: 'inherit',
    fontSize: '14px',
    lineHeight: 1.5,
    color: cssVar.colorText,
    textAlign: 'start',
  },
  paused: {
    borderStyle: 'dashed',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  separated: { marginBlockStart: '8px' },
  task: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    maxInlineSize: '100%',
    fontSize: '14px',
    fontWeight: 600,
  },
  taskLabel: {
    display: '-webkit-box',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
  },
  waiting: { stroke: cssVar.colorText },
  wires: {
    pointerEvents: 'none',
    position: 'absolute',
    inset: 0,
    inlineSize: '100%',
    blockSize: '100%',
    fill: 'none',
    stroke: cssVar.colorTextQuaternary,
    strokeWidth: 1.5,
  },
});

export interface RouteGraphBranchNode {
  /** Label shown on the downward flow connector leading into this step (flowchart mode). */
  connectorLabel?: string;
  /** Render the incoming connector dashed (e.g. when the previous step is paused/skipped). */
  connectorPaused?: boolean;
  content: ReactNode;
  /** Optional fold/expand control rendered along the spine right before this step. */
  foldControl?: ReactNode;
  id: string;
  paused?: boolean;
  separated?: boolean;
}

interface RouteGraphProps {
  agent?: InboundWebhookItem['agent'];
  branches: RouteGraphBranchNode[];
  delivered?: boolean;
  pending?: boolean;
  task?: {
    canEdit: boolean;
    editor?: ReactNode;
    expanded: boolean;
    flowHint?: string;
    instructions: string;
    onToggle: () => void;
  };
}

/**
 * - With `task` (Webhook configuration): renders a top-to-bottom sequential decision flowchart
 *   where requests start at the trigger card, step down through each rule when unmatched (`↓`),
 *   and deliver horizontally (`→`) when matched.
 * - Without `task` (Delivery log call path): renders the agent-to-channels parallel receipt wires.
 */
const RouteGraph = ({ agent, branches, delivered, pending, task }: RouteGraphProps) => {
  const { t } = useTranslation('agent');
  const graph = useRef<HTMLDivElement>(null);
  const agentName = agentDisplayName(agent, t('webhook.untitledAgent'));
  const instructions = task?.instructions.trim();
  const canExpand = Boolean(task && (task.canEdit || instructions));

  useLayoutEffect(() => {
    if (task) return;
    const root = graph.current;
    if (!root) return;
    const svg = root.querySelector('svg[data-wires]');
    if (!svg) return;
    const paths = svg.querySelectorAll('path');
    const nodes = root.querySelectorAll('[data-node]');
    const draw = () => {
      const box = root.getBoundingClientRect();
      if (!box.width || !box.height) return;
      svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
      const [hub, ...targets] = Array.from(nodes, (node) => {
        const rect = node.getBoundingClientRect();
        const x = rect.left - box.left;
        const y = rect.top - box.top;
        return {
          bottom: y + rect.height,
          left: x,
          right: x + rect.width,
          y: y + rect.height / 2,
        };
      });
      if (!hub) return;
      const rtl = getComputedStyle(root).direction === 'rtl';
      for (const [index, target] of targets.entries()) {
        const start = rtl ? hub.left : hub.right;
        const end = rtl ? target.right : target.left;
        const mid = (start + end) / 2;
        const stacked = rtl ? end > start : end < start;
        const rail = end + (rtl ? 16 : -16);
        const d = stacked
          ? `M${rail} ${hub.bottom} V${target.y - 12} Q${rail} ${target.y} ${end} ${target.y}`
          : `M${start} ${hub.y} C${mid} ${hub.y} ${mid} ${target.y} ${end} ${target.y}`;
        paths[index]?.setAttribute('d', d);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [branches, task]);

  if (task) {
    const entryHeader = (
      <>
        <Flexbox gap={4} style={{ minWidth: 0 }}>
          <span {...stylex.props(styles.muted)}>{t('webhook.details.trigger')}</span>
          <span {...stylex.props(styles.task)}>
            <span {...stylex.props(styles.taskLabel)}>
              {instructions || t('webhook.details.defaultTask')}
            </span>
            {canExpand && (
              <Icon
                className={stylex.props(styles.muted).className}
                size={ICON_SIZE.xs}
                icon={
                  task.expanded ? ChevronDownIcon : task.canEdit ? PencilIcon : ChevronRightIcon
                }
              />
            )}
          </span>
        </Flexbox>
        {task.flowHint && <span {...stylex.props(styles.mutedHint)}>{task.flowHint}</span>}
      </>
    );

    return (
      <div {...stylex.props(styles.container)}>
        <div {...stylex.props(styles.flowColumn)}>
          <div {...stylex.props(styles.flowEntry)}>
            {canExpand ? (
              <button
                aria-expanded={task.expanded}
                type={'button'}
                title={t(
                  task.canEdit ? 'webhook.form.instructions.label' : 'webhook.details.instructions',
                )}
                {...stylex.props(styles.flowEntryButton)}
                onClick={task.onToggle}
              >
                {entryHeader}
              </button>
            ) : (
              <div {...stylex.props(styles.flowEntryStatic)}>{entryHeader}</div>
            )}
            {task.expanded && task.editor}
          </div>

          {branches.map(({ connectorLabel, connectorPaused, content, foldControl, id, paused }) => (
            <div key={id} {...stylex.props(styles.flowColumn)}>
              {foldControl && (
                <div {...stylex.props(styles.connector)}>
                  <span {...stylex.props(styles.connectorLine, styles.connectorLinePaused)} />
                  {foldControl}
                </div>
              )}
              {connectorLabel && (
                <div {...stylex.props(styles.connector)}>
                  <span
                    {...stylex.props(
                      styles.connectorLine,
                      connectorPaused && styles.connectorLinePaused,
                    )}
                  />
                  <Icon
                    className={stylex.props(styles.connectorIcon).className}
                    icon={ArrowDownIcon}
                    size={ICON_SIZE.xs}
                  />
                  <span>{connectorLabel}</span>
                </div>
              )}
              <div {...stylex.props(styles.branch, paused && styles.paused)}>{content}</div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div {...stylex.props(styles.container)}>
      <div ref={graph} {...stylex.props(styles.diagram)}>
        <svg aria-hidden data-wires {...stylex.props(styles.wires)}>
          {branches.map(({ id, paused }) => (
            <path
              key={id}
              strokeDasharray={paused ? '4 4' : undefined}
              {...stylex.props(
                pending && styles.waiting,
                delivered && styles.delivered,
                pending && styles.flowing,
              )}
            />
          ))}
        </svg>
        <div data-node {...stylex.props(styles.node)}>
          <span {...stylex.props(styles.agent)}>
            {agent ? (
              <AgentAvatar
                agentId={agent.id}
                avatar={agent.avatar}
                background={agent.backgroundColor ?? undefined}
                name={agentName}
                size={24}
              />
            ) : (
              <Icon icon={BotIcon} />
            )}
            <span title={agentName} {...stylex.props(styles.label)}>
              {agentName}
            </span>
          </span>
        </div>
        <div {...stylex.props(styles.branches)}>
          {branches.map(({ content, id, paused, separated }) => (
            <div
              data-node
              key={id}
              {...stylex.props(
                styles.branch,
                paused && styles.paused,
                separated && styles.separated,
              )}
            >
              {content}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default RouteGraph;
