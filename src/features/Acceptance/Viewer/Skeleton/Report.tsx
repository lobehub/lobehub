'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import Sketch, { SketchBlock, SketchPart } from '@/components/Skeleton/Sketch';
import { sx } from '@/styles/sx';

import { columnStyles } from '../columnStyles';
import { acceptanceReadingColumnMaxWidth } from '../layout';

const styles = stylex.create({
  band: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    paddingBlockStart: 20,
  },
  check: {
    paddingInline: 16,
  },
  decision: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    flex: 'none',
    paddingBlock: 20,
  },
  // Cut off by the decision bar rather than shrunk, as the real checklist is.
  list: {
    flex: '1',
    minHeight: 0,
    overflow: 'hidden',
    paddingBlockStart: 20,
  },
  row: {
    alignItems: 'center',
    display: 'flex',
    gap: 12,
  },
});

const column = { maxWidth: acceptanceReadingColumnMaxWidth };

const Check = ({ evidence, step, width }: { evidence?: boolean; step: number; width: string }) => (
  <SketchPart gap={16} step={step}>
    <div {...stylex.props(styles.row, styles.check)}>
      <SketchBlock height={16} radius={8} width={16} />
      <SketchBlock height={14} width={width} />
      <span style={{ flex: 1 }} />
      <SketchBlock height={20} width={88} />
    </div>
    {evidence && (
      <div style={{ display: 'flex', gap: 12, paddingInline: 16 }}>
        <SketchBlock height={220} radius={8} style={{ flex: 1 }} />
        <SketchBlock height={220} radius={8} style={{ flex: 1 }} />
      </div>
    )}
  </SketchPart>
);

/** The checks on their own, for the places that show nothing but the list. */
export const ChecksSketch = ({ height }: { height: number }) => (
  <Sketch style={{ gap: 28, height, paddingBlock: 16 }}>
    <Check step={0} width={'38%'} />
    <Check step={1} width={'46%'} />
    <Check step={2} width={'32%'} />
  </Sketch>
);

/** An acceptance report before it is in: who asked for what, its tabs, the checks, the verdict. */
const ReportSketch = () => (
  <Sketch>
    <div {...stylex.props(styles.band)}>
      <div {...sx(columnStyles.column, { ...column, boxSizing: 'border-box' })}>
        <SketchPart gap={14} step={0}>
          <SketchBlock height={22} width={'46%'} />
          <div {...stylex.props(styles.row)}>
            <SketchBlock height={22} radius={11} width={112} />
            <SketchBlock height={18} radius={9} width={18} />
            <SketchBlock height={12} width={72} />
          </div>
          <SketchBlock height={14} style={{ marginBlockStart: 4 }} width={'62%'} />
          <SketchBlock height={10} width={'34%'} />
        </SketchPart>
        <SketchPart
          step={1}
          style={{ alignItems: 'center', flexDirection: 'row', gap: 36, height: 40, marginTop: 28 }}
        >
          {[68, 96, 64].map((width) => (
            <SketchBlock height={14} key={width} width={width} />
          ))}
        </SketchPart>
      </div>
    </div>
    <div {...stylex.props(styles.list)}>
      <div
        {...sx(columnStyles.column, {
          ...column,
          boxSizing: 'border-box',
          display: 'flex',
          flexDirection: 'column',
          gap: 32,
        })}
      >
        <SketchPart step={2} style={{ alignItems: 'center', flexDirection: 'row', gap: 20 }}>
          {[52, 44, 50, 46].map((width) => (
            <SketchBlock height={12} key={width} width={width} />
          ))}
        </SketchPart>
        <Check evidence step={3} width={'38%'} />
        <Check step={4} width={'46%'} />
        <Check step={5} width={'32%'} />
      </div>
    </div>
    <div {...stylex.props(styles.decision)}>
      <div {...sx(columnStyles.column, { ...column, boxSizing: 'border-box' })}>
        <SketchPart step={6} style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
          <SketchBlock height={20} radius={10} width={20} />
          <SketchBlock height={14} width={'36%'} />
          <span style={{ flex: 1 }} />
          <SketchBlock height={32} radius={8} width={96} />
        </SketchPart>
      </div>
    </div>
  </Sketch>
);

export default ReportSketch;
