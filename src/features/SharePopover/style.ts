import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  badge: {
    width: densityTokens['--lobe-density-icon-box'],
    height: densityTokens['--lobe-density-icon-box'],
    borderRadius: densityTokens['--lobe-density-radius'],

    color: cssVar.colorTextSecondary,

    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',

    transition: `background 200ms ${cssVar.motionEaseOut}, color 200ms ${cssVar.motionEaseOut}`,
  },
  badgeActive: {
    color: cssVar.colorSuccess,
    backgroundColor: cssVar.colorSuccessBg,
    backgroundImage: 'none',
  },
  container: {
    padding: densityTokens['--lobe-density-section-gap'],
  },
  divider: {
    height: '1px',
    marginInline: '4px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  exportHint: {
    overflow: 'hidden',

    fontSize: '12px',
    color: cssVar.colorTextDescription,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  exportIcon: {
    flex: 'none',
    color: cssVar.colorTextTertiary,
  },
  exportLabel: {
    flex: '1',
    textAlign: 'start',
  },
  exportRow: {
    cursor: 'pointer',

    display: 'flex',
    gap: '10px',
    alignItems: 'center',

    width: '100%',
    minHeight: densityTokens['--lobe-density-row-height'],
    marginBlockStart: densityTokens['--lobe-density-space-xs'],
    paddingInline: '10px',
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: densityTokens['--lobe-density-radius'],

    font: 'inherit',
    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorText,

    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',

    transition: `background 150ms ${cssVar.motionEaseOut}`,

    outline: { 'default': null, ':focus-visible': `2px solid ${cssVar.colorPrimaryBorder}` },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  notice: {
    paddingBlock: '8px',
    paddingInline: '10px',
    borderRadius: densityTokens['--lobe-density-radius'],

    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorWarningText,

    backgroundColor: cssVar.colorWarningBg,
    backgroundImage: 'none',
  },
  panel: {
    padding: '6px',
  },
  section: {
    paddingBlockStart: densityTokens['--lobe-density-space-md'],
    paddingBlockEnd: densityTokens['--lobe-density-space-base'],
    paddingInline: '10px',
  },
  url: {
    flex: '1',
    minWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
  },
});
