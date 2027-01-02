import type { FlowStepStatus } from '@lobechat/builtin-tool-group-management';
import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';

import StepStatusIcon from './StepStatusIcon';

const styles = stylex.create({
  content: { minWidth: 0 },
  gap: { borderInlineStartStyle: 'dashed' },
  hit: {
    cursor: 'pointer',
    borderRadius: '8px',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
  },
  // Runs from under this number to right above the next one, through the padding of both rows.
  line: {
    position: 'absolute',
    insetBlockEnd: '-5px',
    insetBlockStart: '33px',
    insetInlineStart: '17px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorder,
    pointerEvents: 'none',
  },
  // The middle of the title's first line.
  node: { flex: 'none', marginBlockStart: '1px' },
  root: { position: 'relative', width: '100%' },
});

interface StepRailProps {
  'children': ReactNode;
  'data-status'?: string;
  'data-testid'?: string;
  /** How this step is tied to the one drawn below it; a `gap` leaves steps out in between. */
  'link'?: 'gap' | 'next';
  'number': number;
  'onClick'?: () => void;
  'status'?: FlowStepStatus;
}

/** A step on the line 1 – 2 – 3 that runs down every list of steps. */
const StepRail = memo<StepRailProps>(({ children, link, number, onClick, status, ...rest }) => (
  <div {...stylex.props(styles.root)}>
    <Flexbox
      horizontal
      gap={10}
      padding={8}
      onClick={onClick}
      {...stylex.props(!!onClick && styles.hit)}
      {...rest}
    >
      <div {...stylex.props(styles.node)}>
        <StepStatusIcon number={number} status={status} />
      </div>
      <Flexbox flex={1} gap={2} {...stylex.props(styles.content)}>
        {children}
      </Flexbox>
    </Flexbox>
    {link && <div {...stylex.props(styles.line, link === 'gap' && styles.gap)} />}
  </div>
));

StepRail.displayName = 'FlowStepRail';

export default StepRail;
