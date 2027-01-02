'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { sx } from '@/styles/sx';

import Sketch, { SketchBlock, SketchPart } from './index';

const ROWS = 32;
/** The columns' share of the width, and how much of a cell its text takes, row by row. */
const COLUMNS = [2, 1.2, 1, 1, 1.4];
const FILLS = [
  [78, 60, 44, 52, 70],
  [62, 72, 50, 38, 54],
  [86, 48, 40, 56, 0],
  [54, 66, 58, 44, 64],
  [70, 54, 0, 48, 46],
];

const styles = stylex.create({
  cell: {
    alignItems: 'center',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: '1px',
    boxSizing: 'border-box',
    display: 'flex',
    minWidth: 0,
    paddingInline: '8px',
  },
  footer: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
    display: 'flex',
    flex: 'none',
    gap: '8px',
    height: '43px',
    paddingInline: '8px',
  },
  grid: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    minHeight: 0,
    overflow: 'hidden',
  },
  gutter: {
    backgroundColor: cssVar.colorFillQuaternary,
    flex: 'none',
    justifyContent: 'center',
    width: '44px',
  },
  head: { backgroundColor: cssVar.colorFillQuaternary, justifyContent: 'center' },
  row: { display: 'flex', flex: 'none' },
});

/** A spreadsheet: the grid with its headers, then the sheet tabs. */
const SheetSketch = () => (
  <Sketch>
    <div {...stylex.props(styles.grid)}>
      {Array.from({ length: ROWS }, (_, row) => (
        <div key={row} {...sx(styles.row, { height: row === 0 ? 22 : 26 })}>
          <div {...stylex.props(styles.cell, styles.gutter)}>
            {row > 0 && <SketchBlock height={8} width={10} />}
          </div>
          {COLUMNS.map((share, column) => {
            const fill = row === 0 ? 0 : FILLS[(row - 1) % FILLS.length][column];
            return (
              <div key={column} {...sx(styles.cell, row === 0 && styles.head, { flex: share })}>
                {row === 0 && <SketchBlock height={8} width={12} />}
                {fill > 0 && (
                  // The light runs down the sheet a few rows at a time.
                  <SketchPart step={Math.floor((row - 1) / 4)} style={{ width: `${fill}%` }}>
                    <SketchBlock height={10} />
                  </SketchPart>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
    <div {...stylex.props(styles.footer)}>
      <SketchBlock height={22} radius={6} width={72} />
      <SketchBlock height={12} width={56} />
      <SketchBlock height={12} width={48} />
      <span style={{ flex: 1 }} />
      <SketchBlock height={22} radius={6} width={112} />
    </div>
  </Sketch>
);

export default SheetSketch;
