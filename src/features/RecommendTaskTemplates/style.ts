import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { taskTemplateCardMarker, taskTemplateRowMarker } from './markers.stylex';

export { taskTemplateCardMarker, taskTemplateRowMarker } from './markers.stylex';

const COMPACT = ':is(html[data-density="compact"] *)';

export const styles = stylex.create({
  /** Merge with `taskTemplateCardMarker`, which `dismissBtn` listens to. */
  card: {
    borderColor: { 'default': null, ':hover': `${cssVar.colorBorder} !important` },
  },
  /** Merge with `taskTemplateRowMarker`, which `dismissBtn` listens to. */
  compactRow: {
    marginInline: '-8px',
    paddingInlineEnd: '4px',
    borderRadius: cssVar.borderRadius,
    transition: `background ${cssVar.motionDurationFast}`,

    backgroundColor: { 'default': null, ':hover': cssVar.colorFillQuaternary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  compactMain: {
    flex: '1',
    justifyContent: 'flex-start',

    height: 'auto',
    paddingBlock: { default: '6px', [COMPACT]: '4px' },
    paddingInlineStart: '8px',
    paddingInlineEnd: '4px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',

    textAlign: 'start',

    /* compactRow owns the hover highlight; the selector mirrors base-ui's
       variantText hover rule so it can outrank its fill */
    backgroundColor: {
      'default': null,
      ':hover:not(:disabled, [aria-disabled="true"])': 'transparent',
    },
    backgroundImage: {
      'default': null,
      ':hover:not(:disabled, [aria-disabled="true"])': 'none',
    },
  },
  compactTitle: {
    minWidth: 0,
  },
  dismissBtn: {
    pointerEvents: {
      default: 'none',
      [stylex.when.ancestor(':hover', taskTemplateCardMarker)]: 'auto',
      [stylex.when.ancestor(':hover', taskTemplateRowMarker)]: 'auto',
      [stylex.when.ancestor(':focus-within', taskTemplateRowMarker)]: 'auto',
    },
    flexShrink: 0,
    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', taskTemplateCardMarker)]: 1,
      [stylex.when.ancestor(':hover', taskTemplateRowMarker)]: 1,
      [stylex.when.ancestor(':focus-within', taskTemplateRowMarker)]: 1,
    },
    transition: 'opacity 0.15s',
  },
});
