'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch from './index';
import { sketchStyles } from './styles';

const LINES = [
  [28, 96, 72, 12],
  [28, 132, 144, 8],
  [28, 150, 128, 8],
  [28, 168, 136, 8],
  [28, 198, 144, 8],
  [28, 216, 88, 8],
];

const styles = stylex.create({
  art: { display: 'block', margin: 'auto', maxHeight: '60%', width: 200 },
  sheet: {
    fill: cssVar.colorBgContainer,
    stroke: cssVar.colorBorder,
    strokeLinejoin: 'round',
    strokeWidth: 1,
    vectorEffect: 'non-scaling-stroke',
  },
});

/** A file whose kind is not known yet: a sheet with a folded corner. */
const FileSketch = () => (
  <Sketch style={{ justifyContent: 'center' }}>
    <svg aria-hidden viewBox={'0 0 200 260'} {...stylex.props(styles.art)}>
      <path
        d={
          'M12 0.5 H144 L199.5 56 V248 Q199.5 259.5 188 259.5 H12 Q0.5 259.5 0.5 248 V12 Q0.5 0.5 12 0.5 Z'
        }
        {...stylex.props(styles.sheet)}
      />
      <path d={'M144 0.5 V44 Q144 56 156 56 H199.5'} {...stylex.props(styles.sheet)} />
      {LINES.map(([x, y, width, height], index) => (
        <rect
          height={height}
          key={y}
          rx={height / 2}
          width={width}
          x={x}
          y={y}
          {...stylex.props(sketchStyles.fill, sketchStyles.glow(index))}
        />
      ))}
    </svg>
  </Sketch>
);

export default FileSketch;
