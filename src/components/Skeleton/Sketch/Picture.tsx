'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch from './index';
import { sketchStyles } from './styles';

const styles = stylex.create({
  art: {
    display: 'block',
    margin: 'auto',
    maxHeight: '100%',
    maxWidth: 'min(100%, 480px)',
    width: '64%',
  },
  frame: {
    fill: cssVar.colorBgContainer,
    stroke: cssVar.colorBorder,
    strokeWidth: 1,
    vectorEffect: 'non-scaling-stroke',
  },
});

interface PictureSketchProps {
  /** Draws no frame of its own where the picture's box is already on screen. */
  bare?: boolean;
}

/** A photo of two hills under a sun. */
const PictureSketch = ({ bare }: PictureSketchProps) => (
  <Sketch style={{ justifyContent: 'center', padding: bare ? 16 : '56px 16px' }}>
    <svg aria-hidden viewBox={'0 0 480 320'} {...stylex.props(styles.art)}>
      {!bare && (
        <rect height={319} rx={8} width={479} x={0.5} y={0.5} {...stylex.props(styles.frame)} />
      )}
      <circle cx={348} cy={104} r={30} {...stylex.props(sketchStyles.fill, sketchStyles.glow(0))} />
      <path
        d={'M40 280 L156 132 Q168 117 180 132 L296 280 Z'}
        {...stylex.props(sketchStyles.fill, sketchStyles.glow(1))}
      />
      <path
        d={'M252 212 L316 172 Q328 164 338 175 L440 280 L304 280 Z'}
        {...stylex.props(sketchStyles.fill, sketchStyles.glow(2))}
      />
    </svg>
  </Sketch>
);

export default PictureSketch;
