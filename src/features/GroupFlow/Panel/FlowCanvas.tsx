import type { FlowStepStatus } from '@lobechat/builtin-tool-group-management';
import type { ConversationContext, GroupFlowStep } from '@lobechat/types';
import { ActionIcon, Flexbox, Text } from '@lobehub/ui';
import { Surface } from '@lobehub/ui/dashboard';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MinusIcon, PlusIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import FlowAvatar, { useFlowPersonName } from '../FlowAvatar';
import StepStatusIcon from '../StepStatusIcon';
import { useGroupPanelStore } from '../store';
import { toOneLine } from '../textDiff';
import { flowPeople, useFlowText } from '../useFlowText';
import type { FlowMark } from './FlowTab';

const NODE_WIDTH = 248;
const NODE_LEFT = 20;
const HEAD_HEIGHT = 30;
const SUMMARY_HEIGHT = 18;
const MEMBER_HEIGHT = 26;
const NODE_PADDING = 10;
const NODE_GAP = 36;
const LANE = 26;
const LANE_GAP = 16;
const CORNER = 10;
const TOP = 24;

const styles = stylex.create({
  board: {
    position: 'relative',
    overflow: 'auto',
    flex: '1',
    minHeight: '320px',
    borderBlockWidth: '1px',
    borderBlockStyle: 'solid',
    borderBlockColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: `radial-gradient(${cssVar.colorFill} 1px, transparent 1px)`,
    backgroundSize: '16px 16px',
  },
  lines: {
    position: 'absolute',
    inset: 0,
    overflow: 'visible',
    color: cssVar.colorTextQuaternary,
  },
  node: {
    cursor: 'pointer',
    position: 'absolute',
    width: `${NODE_WIDTH}px`,
    borderRadius: '12px',
    boxShadow: { 'default': cssVar.boxShadowSecondary, ':hover': cssVar.boxShadow },
    transition: 'box-shadow 0.2s',
  },
  outline: (color: string) => ({
    outlineWidth: '1px',
    outlineStyle: 'solid',
    outlineColor: color,
  }),
  place: (top: number, left: number) => ({
    insetBlockStart: `${top}px`,
    insetInlineStart: `${left}px`,
  }),
  returnPathLabel: {
    position: 'absolute',
    translate: '-50% -50%',
    paddingBlock: '2px',
    paddingInline: '6px',
    borderRadius: '6px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
    backgroundColor: cssVar.colorBgLayout,
  },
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
    boxShadow: cssVar.boxShadowTertiary,
  },
  zoomValue: { minWidth: '36px', fontSize: '12px', textAlign: 'center' },
});

/** Which nodes stand out: where the run is now, then what was just changed. */
const outlineOf = (status?: FlowStepStatus, mark?: FlowMark): string | undefined => {
  if (status === 'running') return cssVar.colorWarning;
  if (status === 'waiting') return cssVar.colorInfo;
  if (status === 'error') return cssVar.colorError;
  return mark ? cssVar.colorInfoBorder : undefined;
};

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
  const { summary } = useFlowText(context.groupId);
  const [zoom, setZoom] = useState(1);

  let top = TOP;
  const nodes = steps.map((step) => {
    const people = flowPeople(step, context.agentId);
    // Where it goes back to is drawn; the node says what is done.
    const text = toOneLine(step.instruction || step.passCriteria || '') || summary(step, steps);
    const height =
      NODE_PADDING * 2 +
      HEAD_HEIGHT +
      (text ? SUMMARY_HEIGHT : 0) +
      people.length * MEMBER_HEIGHT +
      (people.length ? 6 : 0);
    const node = { height, people, step, text, top };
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
        to: target.top + target.height / 2,
        x: right + LANE + lane * LANE_GAP,
      },
    ];
  });
  const width = Math.max(right, ...returnPaths.map((item) => item.x)) + 40;

  return (
    <div {...stylex.props(styles.board)} data-testid={'flow-canvas'}>
      <div style={{ height: height * zoom, width: width * zoom }}>
        <div {...stylex.props(styles.surface, styles.scaled(height, zoom))}>
          <svg height={height} width={width} {...stylex.props(styles.lines)}>
            {nodes.slice(1).map((node, index) => {
              const from = nodes[index].top + nodes[index].height;
              return (
                <g fill={'none'} key={node.step.id} stroke={'currentColor'} strokeWidth={1.5}>
                  <circle cx={middle} cy={from} fill={'currentColor'} r={2.5} stroke={'none'} />
                  <path d={`M ${middle} ${from} V ${node.top - 4}`} />
                  <path
                    d={`M ${middle - 4} ${node.top - 8} L ${middle} ${node.top - 3} L ${middle + 4} ${node.top - 8}`}
                    strokeLinecap={'round'}
                    strokeLinejoin={'round'}
                  />
                </g>
              );
            })}
            {returnPaths.map(({ from, id, to, x }) => (
              <g fill={'none'} key={id} stroke={'currentColor'} strokeWidth={1.5}>
                <circle cx={right} cy={from} fill={'currentColor'} r={2.5} stroke={'none'} />
                <path
                  d={`M ${right} ${from} H ${x - CORNER} Q ${x} ${from} ${x} ${from - CORNER} V ${to + CORNER} Q ${x} ${to} ${x - CORNER} ${to} H ${right + 5}`}
                  strokeDasharray={'4 4'}
                />
                <path
                  d={`M ${right + 9} ${to - 4} L ${right + 4} ${to} L ${right + 9} ${to + 4}`}
                  strokeLinecap={'round'}
                  strokeLinejoin={'round'}
                />
              </g>
            ))}
          </svg>
          {nodes.map(({ height: nodeHeight, people, step, text, top: nodeTop }, index) => {
            const mark = marks.get(step.id);
            const status = statusOf(step);
            const outline = outlineOf(status, mark);
            return (
              <div
                data-testid={'flow-canvas-node'}
                key={step.id}
                onClick={() => openStep(step.id)}
                {...stylex.props(
                  styles.node,
                  styles.place(nodeTop, NODE_LEFT),
                  !!outline && styles.outline(outline),
                )}
              >
                <Surface
                  style={{
                    backgroundColor: cssVar.colorBgElevated,
                    borderRadius: 12,
                    height: nodeHeight,
                    padding: `${NODE_PADDING - 1}px 11px`,
                  }}
                >
                  <Flexbox horizontal align={'center'} gap={8} height={HEAD_HEIGHT}>
                    <StepStatusIcon number={index + 1} status={status} />
                    <Text ellipsis style={{ flex: 1 }} weight={600}>
                      {step.title}
                    </Text>
                    {mark && (
                      <Text fontSize={12} style={{ flex: 'none' }} type={'info'}>
                        {t(`flow.mark.${mark}`)}
                      </Text>
                    )}
                  </Flexbox>
                  {text && (
                    <Text
                      ellipsis
                      fontSize={12}
                      style={{ height: SUMMARY_HEIGHT, lineHeight: `${SUMMARY_HEIGHT}px` }}
                      type={'secondary'}
                    >
                      {text}
                    </Text>
                  )}
                  {people.length > 0 && (
                    <Flexbox style={{ paddingBlockStart: 6 }}>
                      {people.map((agentId) => (
                        <Flexbox
                          horizontal
                          align={'center'}
                          gap={8}
                          height={MEMBER_HEIGHT}
                          key={agentId}
                        >
                          <FlowAvatar agentId={agentId} groupId={context.groupId} size={20} />
                          <Text ellipsis fontSize={12}>
                            {getName(agentId)}
                          </Text>
                        </Flexbox>
                      ))}
                    </Flexbox>
                  )}
                </Surface>
              </div>
            );
          })}
          {returnPaths.map(({ count, from, id, to, x }) => (
            <span
              key={id}
              {...stylex.props(styles.returnPathLabel, styles.place((from + to) / 2, x))}
            >
              {t('flow.step.backTimes', { count })}
            </span>
          ))}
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
