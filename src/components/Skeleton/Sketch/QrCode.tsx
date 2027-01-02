'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch from './index';
import { sketchStyles } from './styles';

/** Corners of the three squares a scanner looks for. */
const FINDERS = [
  [0, 0],
  [14, 0],
  [0, 14],
];

/** Rows of modules: x, y and length, on the grid of a 21 × 21 code. */
const MODULES = [
  [9, 0, 3],
  [8, 2, 2],
  [11, 3, 2],
  [9, 5, 3],
  [0, 9, 4],
  [6, 8, 5],
  [13, 9, 3],
  [18, 8, 3],
  [2, 11, 5],
  [9, 11, 6],
  [17, 11, 2],
  [9, 14, 3],
  [14, 14, 4],
  [19, 15, 2],
  [8, 17, 5],
  [15, 17, 3],
  [10, 20, 4],
  [16, 20, 5],
];

const styles = stylex.create({
  art: { display: 'block' },
  finder: { fill: 'none', stroke: cssVar.colorFillSecondary, strokeWidth: 1 },
  // The slot is white in either theme, so the theme's own fill would vanish on it.
  whiteCardFill: { fill: 'rgb(0 0 0 / 10%)' },
  whiteCardStroke: { stroke: 'rgb(0 0 0 / 10%)' },
});

interface QrCodeSketchProps {
  size: number;
  /** Set where the code sits on a white card in both themes. */
  whiteCard?: boolean;
}

/** A QR code that is still being issued, at the size of the one that replaces it. */
const QrCodeSketch = ({ whiteCard, size }: QrCodeSketchProps) => (
  <Sketch style={{ flex: 'none', height: size, width: size }}>
    <svg aria-hidden height={size} viewBox={'0 0 21 21'} width={size} {...stylex.props(styles.art)}>
      {FINDERS.map(([x, y], index) => (
        <g key={index} {...stylex.props(sketchStyles.glow(index))}>
          <rect
            height={6}
            rx={1}
            width={6}
            x={x + 0.5}
            y={y + 0.5}
            {...stylex.props(styles.finder, whiteCard && styles.whiteCardStroke)}
          />
          <rect
            height={3}
            rx={0.5}
            width={3}
            x={x + 2}
            y={y + 2}
            {...stylex.props(sketchStyles.fill, whiteCard && styles.whiteCardFill)}
          />
        </g>
      ))}
      {MODULES.map(([x, y, width]) => (
        <rect
          height={1}
          key={`${x}-${y}`}
          rx={0.3}
          width={width}
          x={x}
          y={y}
          {...stylex.props(
            sketchStyles.fill,
            whiteCard && styles.whiteCardFill,
            sketchStyles.glow(Math.floor(y / 5)),
          )}
        />
      ))}
    </svg>
  </Sketch>
);

export default QrCodeSketch;
