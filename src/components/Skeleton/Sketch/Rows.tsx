'use client';

import type { CSSProperties } from 'react';

import Sketch, { SketchBlock, SketchPart } from './index';

const WIDTHS = [
  ['46%', '72%'],
  ['58%', '64%'],
  ['38%', '80%'],
];

interface RowsSketchProps {
  /** Draws the tile that leads each row: a square for a file or tool, a circle for a person. */
  lead?: 'circle' | 'square';
  rows?: number;
  style?: CSSProperties;
}

/** A list: each row a title over a line of detail. Only as tall as its rows. */
const RowsSketch = ({ lead, rows = 4, style }: RowsSketchProps) => (
  <Sketch style={{ flex: 'none', gap: 20, height: 'auto', paddingBlock: 8, ...style }}>
    {Array.from({ length: rows }, (_, index) => {
      const [title, detail] = WIDTHS[index % WIDTHS.length];
      return (
        <SketchPart
          gap={12}
          key={index}
          step={index}
          style={{ alignItems: 'center', flexDirection: 'row' }}
        >
          {lead && <SketchBlock height={32} radius={lead === 'circle' ? '50%' : 8} width={32} />}
          <div style={{ display: 'flex', flex: 1, flexDirection: 'column', gap: 8, minWidth: 0 }}>
            <SketchBlock height={14} width={title} />
            <SketchBlock height={10} width={detail} />
          </div>
        </SketchPart>
      );
    })}
  </Sketch>
);

export default RowsSketch;
