'use client';

import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { BotIcon, ChevronDownIcon, ChevronRightIcon, PencilIcon } from 'lucide-react';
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
    borderColor: cssVar.colorFill,
    borderRadius: cssVar.borderRadiusLG,
  },
  branches: {
    display: 'grid',
    gap: '8px',
    minInlineSize: 0,
    marginInlineStart: { default: 0, [NARROW]: '32px' },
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
  editable: {
    cursor: 'pointer',
    backgroundColor: { 'default': cssVar.colorBgContainer, ':hover': cssVar.colorFillQuaternary },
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
  paused: { borderStyle: 'dashed' },
  separated: { marginBlockStart: '8px' },
  task: {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    maxInlineSize: '100%',
    fontSize: '15px',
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

interface RouteGraphProps {
  agent?: InboundWebhookItem['agent'];
  branches: { content: ReactNode; id: string; paused?: boolean; separated?: boolean }[];
  delivered?: boolean;
  pending?: boolean;
  task?: { canEdit: boolean; expanded: boolean; instructions: string; onToggle: () => void };
}

/** The grid owns layout. Wires follow the actual node centers as rules expand or wrap. */
const RouteGraph = ({ agent, branches, delivered, pending, task }: RouteGraphProps) => {
  const { t } = useTranslation('agent');
  const graph = useRef<HTMLDivElement>(null);
  const agentName = agentDisplayName(agent, t('webhook.untitledAgent'));
  const instructions = task?.instructions.trim();
  const canExpand = task && (task.canEdit || !!instructions);

  useLayoutEffect(() => {
    const root = graph.current!;
    const svg = root.querySelector('svg[data-wires]')!;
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
      const rtl = getComputedStyle(root).direction === 'rtl';
      for (const [index, target] of targets.entries()) {
        const start = rtl ? hub.left : hub.right;
        const end = rtl ? target.right : target.left;
        const mid = (start + end) / 2;
        // On narrow screens the branches share a rail below the task card.
        const stacked = rtl ? end > start : end < start;
        const rail = end + (rtl ? 16 : -16);
        const d = stacked
          ? `M${rail} ${hub.bottom} V${target.y - 12} Q${rail} ${target.y} ${end} ${target.y}`
          : `M${start} ${hub.y} C${mid} ${hub.y} ${mid} ${target.y} ${end} ${target.y}`;
        paths[index].setAttribute('d', d);
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [branches]);

  const content = task ? (
    <>
      <span {...stylex.props(styles.muted)}>{t('webhook.details.trigger')}</span>
      <span {...stylex.props(styles.task)}>
        <span {...stylex.props(styles.taskLabel)}>
          {instructions || t('webhook.details.defaultTask')}
        </span>
        {canExpand && (
          <Icon
            className={stylex.props(styles.muted).className}
            icon={task.expanded ? ChevronDownIcon : task.canEdit ? PencilIcon : ChevronRightIcon}
            size={ICON_SIZE.xs}
          />
        )}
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
        {canExpand ? (
          <button
            data-node
            aria-expanded={task.expanded}
            type={'button'}
            title={t(
              task.canEdit ? 'webhook.form.instructions.label' : 'webhook.details.instructions',
            )}
            {...stylex.props(styles.node, styles.editable)}
            onClick={task.onToggle}
          >
            {content}
          </button>
        ) : (
          <div data-node {...stylex.props(styles.node)}>
            {content}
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
