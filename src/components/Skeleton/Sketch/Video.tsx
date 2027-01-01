'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch from './index';
import { sketchStyles } from './styles';

const styles = stylex.create({
  art: { display: 'block', margin: 'auto', maxHeight: '100%', maxWidth: 720, width: '100%' },
  frame: {
    fill: cssVar.colorBgContainer,
    stroke: cssVar.colorBorder,
    strokeWidth: 1,
    vectorEffect: 'non-scaling-stroke',
  },
});

/** A 16:9 player: the play button, then its controls. */
const VideoSketch = () => (
  <Sketch style={{ justifyContent: 'center', padding: 16 }}>
    <svg aria-hidden viewBox={'0 0 640 360'} {...stylex.props(styles.art)}>
      <rect height={359} rx={8} width={639} x={0.5} y={0.5} {...stylex.props(styles.frame)} />
      <path
        d={'M320 138 a42 42 0 1 0 0.01 0 Z M308 162 L338 180 L308 198 Z'}
        fillRule={'evenodd'}
        {...stylex.props(sketchStyles.fill, sketchStyles.glow(0))}
      />
      <g {...stylex.props(sketchStyles.glow(1))}>
        <rect height={10} rx={5} width={10} x={24} y={322} {...stylex.props(sketchStyles.fill)} />
        <rect height={8} rx={4} width={56} x={46} y={323} {...stylex.props(sketchStyles.fill)} />
      </g>
      <g {...stylex.props(sketchStyles.glow(2))}>
        <rect height={4} rx={2} width={456} x={118} y={325} {...stylex.props(sketchStyles.fill)} />
        <rect height={10} rx={5} width={28} x={588} y={322} {...stylex.props(sketchStyles.fill)} />
      </g>
    </svg>
  </Sketch>
);

export default VideoSketch;
