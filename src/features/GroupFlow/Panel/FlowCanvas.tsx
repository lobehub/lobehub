import type { FlowStepStatus } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext, GroupFlowStep } from '@lobechat/types';
import { ActionIcon, Flexbox, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MinusIcon, PlusIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import FlowAvatar, { FlowAvatars, useFlowPersonName } from '../FlowAvatar';
import StepStatusIcon from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import type { FlowMark } from './FlowTab';
import { flowPeople } from './FlowTab';

const NODE_WIDTH = 210;
const NODE_LEFT = 24;
const NODE_HEIGHT = 40;
const MEMBER_HEIGHT = 26;
const NODE_GAP = 44;
const RETURN_WIDTH = 34;
const TOP = 20;

const styles = stylex.create({
  board: {
    position: 'relative',
    overflow: 'auto',
    flex: '1',
    minHeight: '320px',
    borderBlockWidth: '1px',
    borderBlockStyle: 'solid',
    borderBlockColor: cssVar.colorBorderSecondary,
    backgroundImage: `radial-gradient(${cssVar.colorFillSecondary} 1px, transparent 1px)`,
    backgroundSize: '16px 16px',
  },
  returnPathLabel: {
    position: 'absolute',
    paddingInline: '4px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
    backgroundColor: cssVar.colorBgContainer,
  },
  marked: { borderColor: { 'default': cssVar.colorInfoBorder, ':hover': cssVar.colorInfo } },
  node: {
    cursor: 'pointer',
    position: 'absolute',
    width: `${NODE_WIDTH}px`,
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorderSecondary, ':hover': cssVar.colorBorder },
    borderRadius: '10px',
    backgroundColor: cssVar.colorBgContainer,
  },
  place: (top: number, left: number) => ({
    insetBlockStart: `${top}px`,
    insetInlineStart: `${left}px`,
  }),
  scaled: (height: number, zoom: number) => ({ height: `${height}px`, scale: String(zoom) }),
  surface: { position: 'relative', transformOrigin: '0 0' },
  zoom: {
    position: 'sticky',
    insetBlockEnd: '8px',
    insetInlineStart: '100%',
    width: 'fit-content',
    marginInlineEnd: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '8px',
    backgroundColor: cssVar.colorBgContainer,
  },
  zoomValue: { minWidth: '36px', fontSize: '12px', textAlign: 'center' },
});

interface FlowCanvasProps {
  context: ConversationContext;
  marks: Map<string, FlowMark>;
  statusOf: (step: GroupFlowStep) => FlowStepStatus | undefined;
  steps: GroupFlowStep[];
}

/** The same steps as a graph. For looking; changing goes through the conversation or the step. */
const FlowCanvas = memo<FlowCanvasProps>(({ context, marks, statusOf, steps }) => {
  const { t } = useTranslation('agentGroup');
  const openStep = useGroupPanelStore((s) => s.openStep);
  const getName = useFlowPersonName(context.groupId);
  const [zoom, setZoom] = useState(1);

  let top = TOP;
  const nodes = steps.map((step) => {
    const members = (step.agentIds?.length ?? 0) > 1 ? step.agentIds! : [];
    const height = NODE_HEIGHT + (members.length ? members.length * MEMBER_HEIGHT + 6 : 0);
    const node = { height, members, step, top };
    top += height + NODE_GAP;
    return node;
  });
  const height = top - NODE_GAP + TOP;
  const middle = NODE_LEFT + NODE_WIDTH / 2;
  const right = NODE_LEFT + NODE_WIDTH;

  const returnPaths = nodes.flatMap((node, index) => {
    const target = nodes.find((item) => item.step.id === node.step.onFail?.backTo);
    if (!target) return [];
    // Return paths that overlap get their own lane.
    const lane = nodes.slice(0, index).filter((item) => item.step.onFail).length;
    return [
      {
        count: node.step.onFail!.maxRetries,
        from: node.top + node.height / 2,
        id: node.step.id,
        lane: RETURN_WIDTH + lane * 16,
        to: target.top + target.height / 2,
      },
    ];
  });

  return (
    <div {...stylex.props(styles.board)} data-testid={'flow-canvas'}>
      <div style={{ height: height * zoom, width: (right + RETURN_WIDTH + 90) * zoom }}>
        <div {...stylex.props(styles.surface, styles.scaled(height, zoom))}>
          <svg
            height={height}
            style={{ inset: 0, overflow: 'visible', position: 'absolute' }}
            width={right + RETURN_WIDTH + 60}
          >
            {nodes.slice(1).map((node, index) => (
              <line
                key={node.step.id}
                stroke={'currentColor'}
                strokeOpacity={0.25}
                x1={middle}
                x2={middle}
                y1={nodes[index].top + nodes[index].height}
                y2={node.top}
              />
            ))}
            {returnPaths.map((returnPath) => (
              <g key={returnPath.id}>
                <path
                  d={`M ${right} ${returnPath.from} C ${right + returnPath.lane} ${returnPath.from}, ${right + returnPath.lane} ${returnPath.to}, ${right + 6} ${returnPath.to}`}
                  fill={'none'}
                  stroke={'currentColor'}
                  strokeDasharray={'4 4'}
                  strokeOpacity={0.5}
                />
                <path
                  d={`M ${right + 8} ${returnPath.to - 4} L ${right + 1} ${returnPath.to} L ${right + 8} ${returnPath.to + 4}`}
                  fill={'none'}
                  stroke={'currentColor'}
                  strokeOpacity={0.5}
                />
              </g>
            ))}
          </svg>
          {returnPaths.map((returnPath) => (
            <span
              key={returnPath.id}
              {...stylex.props(
                styles.returnPathLabel,
                styles.place(
                  (returnPath.from + returnPath.to) / 2 - 10,
                  right + returnPath.lane * 0.75 - 6,
                ),
              )}
            >
              {t('flow.step.backTimes', { count: returnPath.count })}
            </span>
          ))}
          {nodes.map((node, index) => {
            const mark = marks.get(node.step.id);
            return (
              <Flexbox
                height={node.height}
                key={node.step.id}
                onClick={() => openStep(node.step.id)}
                {...stylex.props(
                  styles.node,
                  !!mark && styles.marked,
                  styles.place(node.top, NODE_LEFT),
                )}
              >
                <Flexbox horizontal align={'center'} gap={8} height={NODE_HEIGHT - 2}>
                  <StepStatusIcon number={index + 1} status={statusOf(node.step)} />
                  <Text ellipsis weight={500}>
                    {node.step.title}
                  </Text>
                  <Flexbox flex={1} />
                  {mark && (
                    <Tag color={'blue'} size={'small'}>
                      {t(`flow.mark.${mark}`)}
                    </Tag>
                  )}
                  {node.members.length === 0 && (
                    <FlowAvatars
                      agentIds={flowPeople(node.step, context.agentId)}
                      groupId={context.groupId}
                      size={20}
                    />
                  )}
                </Flexbox>
                {node.members.map((agentId) => (
                  <Flexbox horizontal align={'center'} gap={8} height={MEMBER_HEIGHT} key={agentId}>
                    <FlowAvatar agentId={agentId} groupId={context.groupId} size={18} />
                    <Text ellipsis fontSize={12}>
                      {getName(agentId)}
                    </Text>
                  </Flexbox>
                ))}
              </Flexbox>
            );
          })}
        </div>
      </div>
      <Flexbox horizontal align={'center'} padding={2} {...stylex.props(styles.zoom)}>
        <ActionIcon
          disabled={zoom <= 0.5}
          icon={MinusIcon}
          size={'small'}
          title={t('flow.view.zoomOut')}
          onClick={() => setZoom((value) => Math.max(0.5, value - 0.25))}
        />
        <span {...stylex.props(styles.zoomValue)}>{Math.round(zoom * 100)}%</span>
        <ActionIcon
          disabled={zoom >= 1.5}
          icon={PlusIcon}
          size={'small'}
          title={t('flow.view.zoomIn')}
          onClick={() => setZoom((value) => Math.min(1.5, value + 0.25))}
        />
      </Flexbox>
    </div>
  );
});

FlowCanvas.displayName = 'FlowCanvas';

export default FlowCanvas;
