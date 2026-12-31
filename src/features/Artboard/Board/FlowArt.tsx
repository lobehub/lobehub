'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { sketchStyles } from '@/components/Skeleton/Sketch/styles';

import { edgeArrow, edgeCurve, type Point } from '../Canvas/curve';

const BOARD = { h: 180, w: 288 };
const ARROW = 9;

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

const styles = stylex.create({
  art: {
    display: 'block',
    maxHeight: '100%',
    maxWidth: 960,
    overflow: 'visible',
    width: '100%',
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
});

/** A sketch of screens joined by arrows, for the surfaces that show a flow. */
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
        <g {...stylex.props(sketchStyles.glow(index))}>
          <rect
            height={8}
            rx={4}
            width={56 + (index % 3) * 20}
            y={-18}
            {...stylex.props(sketchStyles.fill)}
          />
          {SCREENS[screen].map(([bx, by, width, height, radius = height / 2]) => (
            <rect
              height={height}
              key={`${bx}-${by}`}
              rx={radius}
              width={width}
              x={bx}
              y={by}
              {...stylex.props(sketchStyles.fill)}
            />
          ))}
        </g>
      </g>
    ))}
  </svg>
);

export default FlowArt;
