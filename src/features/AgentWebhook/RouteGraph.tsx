'use client';

import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BotIcon, ChevronDownIcon, ChevronRightIcon, PencilIcon } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

const NARROW = '@container (max-width: 560px)';
const flow = stylex.keyframes({ to: { strokeDashoffset: -8 } });

const styles = stylex.create({
  agent: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    maxInlineSize: '100%',
  },
  branch: {
    minInlineSize: 0,
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
  },
  branches: {
    display: 'grid',
    gap: '8px',
    minInlineSize: 0,
    marginInlineStart: { default: 0, [NARROW]: '24px' },
  },
  chevron: {
    stroke: cssVar.colorTextTertiary,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    strokeWidth: 1.35,
  },
  chevronPaused: {
    stroke: cssVar.colorTextQuaternary,
  },
  container: {
    containerType: 'inline-size',
    minInlineSize: 0,
    padding: '16px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainerSecondary,
  },
  delivered: { stroke: cssVar.colorSuccess },
  diagram: {
    position: 'relative',
    display: 'grid',
    gridTemplateColumns: {
      default: 'minmax(196px, 34%) minmax(0, 1fr)',
      [NARROW]: 'minmax(0, 1fr)',
    },
    alignItems: 'center',
    gap: { default: '32px', [NARROW]: '12px' },
  },
  diagramCascade: {
    alignItems: 'start',
  },
  editIcon: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  editable: {
    cursor: 'pointer',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillQuaternary },
    transitionProperty: 'border-color, background-color',
    transitionDuration: '150ms',
  },
  editableActive: {
    borderColor: cssVar.colorPrimary,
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
    fontSize: '14px',
    fontWeight: 500,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  muted: {
    fontSize: '12px',
    lineHeight: 1.4,
    color: cssVar.colorTextSecondary,
  },
  node: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'stretch',
    justifyContent: 'center',
    gap: '4px',
    minInlineSize: 0,
    paddingBlock: '12px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    fontFamily: 'inherit',
    fontSize: '14px',
    lineHeight: 1.5,
    color: cssVar.colorText,
    textAlign: 'start',
    backgroundColor: cssVar.colorBgContainer,
  },
  nodeHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
    inlineSize: '100%',
    fontSize: '12px',
    lineHeight: 1.4,
  },
  paused: {
    borderStyle: 'dashed',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  separated: { marginBlockStart: '8px' },
  taskLabel: {
    display: '-webkit-box',
    overflow: 'hidden',
    overflowWrap: 'anywhere',
    fontSize: '14px',
    fontWeight: 500,
    lineHeight: 1.5,
    color: cssVar.colorText,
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
    stroke: cssVar.colorBorder,
    strokeWidth: 1.5,
  },
});

export interface RouteGraphBranchNode {
  content: ReactNode;
  id: string;
  paused?: boolean;
  separated?: boolean;
}

interface RouteGraphProps {
  agent?: InboundWebhookItem['agent'];
  branches: RouteGraphBranchNode[];
  delivered?: boolean;
  pending?: boolean;
  task?: { canEdit: boolean; expanded: boolean; instructions: string; onToggle: () => void };
}

/**
 * Two-column Magpie-style routing stage:
 * - When `task` has 2+ branches (piecewise `if / else-if / else` config): enters the first rule
 *   and cascades top-to-bottom down a sequential trunk wire with downward fallthrough chevrons.
 * - Otherwise (single unconditional branch or `DeliveryLog` parallel receipts): fans out directly
 *   from the hub center via cubic Bezier wires.
 */
const RouteGraph = ({ agent, branches, delivered, pending, task }: RouteGraphProps) => {
  const { t } = useTranslation('agent');
  const graph = useRef<HTMLDivElement>(null);
  const agentName = agentDisplayName(agent, t('webhook.untitledAgent'));
  const instructions = task?.instructions.trim();
  const canExpand = Boolean(task && (task.canEdit || instructions));
  const cascade = Boolean(task) && branches.length > 1;
  const allPaused = branches.length > 0 && branches.every((b) => b.paused);

  useLayoutEffect(() => {
    const root = graph.current;
    if (!root) return;
    const svg = root.querySelector('svg[data-wires]');
    if (!svg) return;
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
          top: y,
          y: y + rect.height / 2,
        };
      });
      if (!hub || !targets.length) return;
      const rtl = getComputedStyle(root).direction === 'rtl';

      if (cascade) {
        const stem = svg.querySelector<SVGPathElement>('path[data-stem]');
        const dir = rtl ? -1 : 1;
        const start = rtl ? hub.left : hub.right;
        const end0 = rtl ? targets[0].right : targets[0].left;
        const stacked = rtl ? end0 > start : end0 < start;
        const radius = 8;
        const trunkX = stacked ? end0 + (rtl ? 14 : -14) : (start + end0) / 2;

        if (stacked) {
          stem?.setAttribute('d', `M${trunkX} ${hub.bottom} V${targets[0].y}`);
          svg
            .querySelector<SVGPathElement>('path[data-arm="0"]')
            ?.setAttribute(
              'd',
              `M${trunkX} ${targets[0].y - radius} Q${trunkX} ${targets[0].y} ${end0} ${targets[0].y}`,
            );
        } else {
          const attachY = Math.min(Math.max(targets[0].y, hub.top + 14), hub.bottom - 14);
          const stemMid = (start + trunkX) / 2;
          stem?.setAttribute(
            'd',
            Math.abs(attachY - targets[0].y) < 1
              ? `M${start} ${targets[0].y} L${trunkX} ${targets[0].y}`
              : `M${start} ${attachY} C${stemMid} ${attachY} ${stemMid} ${targets[0].y} ${trunkX} ${targets[0].y}`,
          );
          svg
            .querySelector<SVGPathElement>('path[data-arm="0"]')
            ?.setAttribute('d', `M${trunkX} ${targets[0].y} L${end0} ${targets[0].y}`);
        }

        for (let index = 1; index < targets.length; index++) {
          const prev = targets[index - 1];
          const target = targets[index];
          const end = rtl ? target.right : target.left;
          const isLast = index === targets.length - 1;
          const midY = (prev.y + target.y) / 2;

          svg
            .querySelector<SVGPathElement>(`path[data-trunk="${index}"]`)
            ?.setAttribute('d', `M${trunkX} ${prev.y} V${isLast ? target.y - radius : target.y}`);
          svg
            .querySelector<SVGPathElement>(`path[data-arm="${index}"]`)
            ?.setAttribute(
              'd',
              `M${trunkX} ${target.y - radius} Q${trunkX} ${target.y} ${trunkX + dir * radius} ${target.y} L${end} ${target.y}`,
            );
          svg
            .querySelector<SVGPathElement>(`path[data-chevron="${index}"]`)
            ?.setAttribute(
              'd',
              `M${trunkX - 3.25} ${midY - 1.75} L${trunkX} ${midY + 2} L${trunkX + 3.25} ${midY - 1.75}`,
            );
        }
        return;
      }

      const paths = svg.querySelectorAll('path[data-wire]');
      for (const [index, target] of targets.entries()) {
        const start = rtl ? hub.left : hub.right;
        const end = rtl ? target.right : target.left;
        const mid = (start + end) / 2;
        const stacked = rtl ? end > start : end < start;
        const rail = end + (rtl ? 14 : -14);
        const d = stacked
          ? `M${rail} ${hub.bottom} V${target.y - 10} Q${rail} ${target.y} ${end} ${target.y}`
          : `M${start} ${hub.y} C${mid} ${hub.y} ${mid} ${target.y} ${end} ${target.y}`;
        paths[index]?.setAttribute('d', d);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [branches, cascade]);

  const hubContent = task ? (
    <>
      <span {...stylex.props(styles.nodeHeader)}>
        <span {...stylex.props(styles.muted)}>{t('webhook.details.trigger')}</span>
        {canExpand && (
          <Icon
            className={stylex.props(styles.editIcon).className}
            icon={task.expanded ? ChevronDownIcon : task.canEdit ? PencilIcon : ChevronRightIcon}
          />
        )}
      </span>
      <span {...stylex.props(styles.taskLabel)}>
        {instructions || t('webhook.details.defaultTask')}
      </span>
    </>
  ) : (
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
  );

  return (
    <div {...stylex.props(styles.container)}>
      <div ref={graph} {...stylex.props(styles.diagram, cascade && styles.diagramCascade)}>
        <svg aria-hidden data-wires {...stylex.props(styles.wires)}>
          {cascade ? (
            <>
              <path data-stem strokeDasharray={allPaused ? '4 4' : undefined} />
              <path data-arm={0} strokeDasharray={branches[0]?.paused ? '4 4' : undefined} />
              {branches.slice(1).map((branch, offset) => {
                const index = offset + 1;
                const anyActiveBelow = branches.slice(index).some((b) => !b.paused);
                return (
                  <g key={branch.id}>
                    <path data-trunk={index} strokeDasharray={anyActiveBelow ? undefined : '4 4'} />
                    <path data-arm={index} strokeDasharray={branch.paused ? '4 4' : undefined} />
                    <path
                      data-chevron={index}
                      {...stylex.props(styles.chevron, !anyActiveBelow && styles.chevronPaused)}
                    />
                  </g>
                );
              })}
            </>
          ) : (
            branches.map(({ id, paused }) => (
              <path
                data-wire
                key={id}
                strokeDasharray={paused ? '4 4' : undefined}
                {...stylex.props(
                  pending && styles.waiting,
                  delivered && styles.delivered,
                  pending && styles.flowing,
                )}
              />
            ))
          )}
        </svg>
        {task && canExpand ? (
          <button
            data-node
            aria-expanded={task.expanded}
            type={'button'}
            title={t(
              task.canEdit ? 'webhook.form.instructions.label' : 'webhook.details.instructions',
            )}
            {...stylex.props(styles.node, styles.editable, task.expanded && styles.editableActive)}
            onClick={task.onToggle}
          >
            {hubContent}
          </button>
        ) : (
          <div data-node {...stylex.props(styles.node)}>
            {hubContent}
          </div>
        )}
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
