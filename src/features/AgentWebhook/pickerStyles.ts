import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

/**
 * The look the webhook forms' pickers share: a field-like trigger that opens a searchable list of
 * rows. Used by the Topic picker and the Channel picker, so the two read as one control.
 */
export const pickerStyles = stylex.create({
  item: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
    inlineSize: '100%',
    minInlineSize: 0,
    paddingBlock: '6px',
    paddingInline: '8px',
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadiusSM,
    font: 'inherit',
    color: cssVar.colorText,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
  itemDisabled: {
    color: cssVar.colorTextQuaternary,
    cursor: 'not-allowed',
    backgroundColor: { 'default': 'transparent', ':hover': 'transparent' },
  },
  itemText: { flex: '1', minInlineSize: 0 },
  list: { overflowY: 'auto', maxBlockSize: '280px' },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  // As wide as its trigger in the 520px form, so the list opens flush with the field.
  popup: { inlineSize: 'min(80vw, 448px)' },
  trigger: {
    alignItems: 'center',
    display: 'flex',
    gap: '8px',
    inlineSize: '100%',
    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadius,
    font: 'inherit',
    color: cssVar.colorText,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  triggerInvalid: { borderColor: cssVar.colorError },
});
