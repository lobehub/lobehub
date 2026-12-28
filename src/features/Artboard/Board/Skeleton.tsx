import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ActionIcon, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { LayersIcon, ListTreeIcon, MessageCirclePlusIcon, MousePointer2Icon } from 'lucide-react';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { sidebarRow } from '@/styles/density.stylex';

import { edgeArrow, edgeCurve, type Point } from '../Canvas/curve';
import { floatStyles } from '../Viewport/floatStyles';
import { toolbarStyles } from '../Viewport/toolbarStyles';
import HeaderBar, { useHeaderToolSize } from './HeaderBar';
import { useNarrow } from './useNarrow';

const BOARD = { h: 180, w: 288 };
const ARROW = 9;
const STAGE_SWITCH = { height: 28, width: 100 };
const STEP_DELAY = 0.18;

type Screen = 'chat' | 'detail' | 'form' | 'grid' | 'list';

/** A short flow with one branch, in the order the light travels through it. */
const BOARDS: { screen: Screen; x: number; y: number }[] = [
  { screen: 'list', x: 0, y: 24 },
  { screen: 'chat', x: 396, y: 24 },
  { screen: 'detail', x: 792, y: 24 },
  { screen: 'form', x: 396, y: 316 },
  { screen: 'grid', x: 792, y: 316 },
];

const EDGES: Point[][] = [
  [
    [288, 114],
    [396, 114],
  ],
  [
    [684, 114],
    [792, 114],
  ],
  [
    [540, 204],
    [540, 316],
  ],
  [
    [684, 406],
    [792, 406],
  ],
];

/** Wireframe blocks inside a board: x, y, width, height, radius. */
type Block = [number, number, number, number, number?];

const SCREENS: Record<Screen, Block[]> = {
  chat: [
    [16, 16, 72, 8],
    [16, 44, 20, 20, 10],
    [46, 46, 148, 16, 8],
    [148, 76, 124, 16, 8],
    [16, 104, 20, 20, 10],
    [46, 106, 176, 16, 8],
    [16, 144, 256, 20, 10],
  ],
  detail: [
    [16, 16, 256, 72, 6],
    [16, 104, 120, 10],
    [16, 126, 256, 6],
    [16, 140, 224, 6],
    [16, 154, 160, 6],
  ],
  form: [
    [88, 24, 112, 10],
    [56, 50, 176, 20, 6],
    [56, 80, 176, 20, 6],
    [56, 110, 176, 20, 6],
    [104, 144, 80, 18, 9],
  ],
  grid: [
    [16, 16, 88, 8],
    [16, 40, 78, 56, 6],
    [105, 40, 78, 56, 6],
    [194, 40, 78, 56, 6],
    [16, 108, 78, 56, 6],
    [105, 108, 78, 56, 6],
    [194, 108, 78, 56, 6],
  ],
  list: [
    [0, 0, 80, 180, 0],
    [96, 16, 64, 8],
    [96, 42, 176, 26, 6],
    [96, 76, 176, 26, 6],
    [96, 110, 176, 26, 6],
    [96, 144, 176, 20, 6],
  ],
};

const travel = stylex.keyframes({
  '0%': { opacity: 0.6 },
  '25%': { opacity: 1 },
  '60%': { opacity: 0.6 },
  '100%': { opacity: 0.6 },
});

const styles = stylex.create({
  art: {
    display: 'block',
    maxHeight: '100%',
    maxWidth: 960,
    overflow: 'visible',
    width: '100%',
  },
  block: {
    fill: cssVar.colorFillSecondary,
  },
  board: {
    fill: cssVar.colorBgContainer,
    stroke: cssVar.colorBorder,
    strokeWidth: 1,
    vectorEffect: 'non-scaling-stroke',
  },
  edge: {
    fill: 'none',
    opacity: 0.6,
    stroke: cssVar.colorTextQuaternary,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    strokeWidth: 1.5,
    vectorEffect: 'non-scaling-stroke',
  },
  label: {
    fill: cssVar.colorFillSecondary,
  },
  root: {
    minHeight: 0,
    minWidth: 0,
  },
  stage: {
    alignItems: 'center',
    backgroundColor: cssVar.colorBgLayout,
    boxSizing: 'border-box',
    display: 'flex',
    flex: '1',
    justifyContent: 'center',
    minHeight: 0,
    overflow: 'hidden',
    // The bottom clears the toolbar, as fitting the real boards does.
    paddingBlockEnd: 72,
    paddingBlockStart: 32,
    paddingInline: '12%',
    position: 'relative',
  },
  step: (delay: string) => ({
    animationDelay: delay,
    animationDuration: '2.4s',
    animationIterationCount: 'infinite',
    animationName: {
      'default': travel,
      '@media (prefers-reduced-motion: reduce)': 'none',
    },
    animationTimingFunction: 'ease-in-out',
  }),
  toolbar: {
    color: cssVar.colorTextQuaternary,
    pointerEvents: 'none',
  },
  toolIcon: {
    alignItems: 'center',
    display: 'flex',
    height: 30,
    justifyContent: 'center',
    width: 30,
  },
});

const FlowArt = () => (
  <svg aria-hidden viewBox={'0 0 1080 496'} {...stylex.props(styles.art)}>
    {EDGES.map((points) => (
      <g key={points.join()}>
        <path d={edgeCurve(points)} {...stylex.props(styles.edge)} />
        <path d={edgeArrow(points, ARROW)} {...stylex.props(styles.edge)} />
      </g>
    ))}
    {BOARDS.map(({ screen, x, y }, index) => (
      <g key={screen} transform={`translate(${x} ${y})`}>
        <rect height={BOARD.h} rx={2} width={BOARD.w} {...stylex.props(styles.board)} />
        <g {...stylex.props(styles.step(`${index * STEP_DELAY}s`))}>
          <rect
            height={8}
            rx={4}
            width={56 + (index % 3) * 20}
            y={-18}
            {...stylex.props(styles.label)}
          />
          {SCREENS[screen].map(([bx, by, width, height, radius = height / 2]) => (
            <rect
              height={height}
              key={`${bx}-${by}`}
              rx={radius}
              width={width}
              x={bx}
              y={by}
              {...stylex.props(styles.block)}
            />
          ))}
        </g>
      </g>
    ))}
  </svg>
);

interface BoardSkeletonProps {
  onClose?: () => void;
  onExitFullscreen?: () => void;
}

/**
 * The board before its data is in: the same header and toolbar places, and a sketch of a flow
 * where the boards will land. The window button already works, so a slow board can be left.
 */
const BoardSkeleton = ({ onClose, onExitFullscreen }: BoardSkeletonProps) => {
  const { t } = useTranslation('project');
  const toolSize = useHeaderToolSize();
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = !!useNarrow(rootRef);

  return (
    <Flexbox
      aria-busy
      aria-label={t('artboard.loading')}
      flex={1}
      height={'100%'}
      ref={rootRef}
      role={'status'}
      {...stylex.props(styles.root)}
    >
      <HeaderBar
        narrow={narrow}
        review={<span />}
        stage={
          <Flexbox horizontal align={'center'} gap={8}>
            <SkeletonBar height={STAGE_SWITCH.height} width={STAGE_SWITCH.width} />
            <SkeletonBar height={sidebarRow.controlHeight} width={72} />
          </Flexbox>
        }
        onClose={onClose}
        onExitFullscreen={onExitFullscreen}
      >
        <Flexbox horizontal align={'center'} gap={2}>
          <ActionIcon
            disabled
            aria-label={t('artboard.header.outline')}
            icon={ListTreeIcon}
            size={toolSize}
          />
          {!narrow && <span {...stylex.props(floatStyles.divider)} />}
          <Flexbox horizontal align={'center'} gap={8} paddingInline={'10px 8px'}>
            <Icon color={cssVar.colorTextQuaternary} icon={LayersIcon} />
            <SkeletonBar height={14} width={120} />
          </Flexbox>
        </Flexbox>
      </HeaderBar>
      <div {...stylex.props(styles.stage)}>
        <FlowArt />
        <div
          aria-hidden
          {...stylex.props(floatStyles.float, floatStyles.bar, toolbarStyles.bar, styles.toolbar)}
        >
          <span {...stylex.props(styles.toolIcon)}>
            <Icon icon={MousePointer2Icon} size={ICON_SIZE.lg} />
          </span>
          <span {...stylex.props(styles.toolIcon)}>
            <Icon icon={MessageCirclePlusIcon} size={ICON_SIZE.lg} />
          </span>
          <span {...stylex.props(floatStyles.divider, toolbarStyles.divider)} />
          <Flexbox align={'center'} height={30} justify={'center'} width={61}>
            <SkeletonBar height={12} width={40} />
          </Flexbox>
        </div>
      </div>
    </Flexbox>
  );
};

export default BoardSkeleton;
