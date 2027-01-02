'use client';

import type { CSSProperties } from 'react';

import Sketch, { SketchBlock, SketchPart } from './index';

/** Per line: the indent in steps, then the width of each token in px. */
type Line = [number, ...number[]];

const BLOCKS: Line[][] = [
  [
    [0, 48, 64, 32, 120],
    [0, 48, 96, 32, 84],
  ],
  [
    [0, 40, 112, 24, 72],
    [1, 56, 88],
    [1, 40, 136, 48],
    [2, 72, 104],
    [2, 48, 64, 96],
    [1, 16],
  ],
  [
    [1, 56, 72, 24],
    [2, 96, 48, 80],
    [2, 64, 128],
    [1, 16],
    [0, 16],
  ],
  [
    [0, 40, 88, 24, 104],
    [1, 72, 56],
    [1, 48, 144],
    [2, 88, 40, 64],
    [1, 16],
    [0, 16],
  ],
];

/** A prompt with its command, then what it printed. */
const TERMINAL: Line[][] = [
  [[0, 12, 88, 56, 104]],
  [
    [0, 184],
    [0, 48, 136],
    [0, 48, 208],
  ],
  [[0, 72, 40, 56]],
];

interface CodeSketchProps {
  style?: CSSProperties;
  variant?: 'code' | 'terminal';
}

/** Lines of source, or of a terminal's output. */
const CodeSketch = ({ style, variant = 'code' }: CodeSketchProps) => (
  <Sketch style={{ gap: 28, paddingBlock: 16, paddingInline: 24, ...style }}>
    {(variant === 'code' ? BLOCKS : TERMINAL).map((block, step) => (
      <SketchPart gap={11} key={step} step={step}>
        {block.map(([indent, ...tokens], row) => (
          <div key={row} style={{ display: 'flex', gap: 8, paddingInlineStart: indent * 20 }}>
            {tokens.map((width, index) => (
              <SketchBlock height={10} key={index} width={width} />
            ))}
          </div>
        ))}
      </SketchPart>
    ))}
  </Sketch>
);

export default CodeSketch;
