import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  dropZone: {
    position: 'relative',
    height: '100%',
  },
  dropZoneActive: {
    backgroundColor: cssVar.colorPrimaryBg,
    backgroundImage: 'none',
    outlineWidth: '1px',
    outlineStyle: 'dashed',
    outlineColor: cssVar.colorPrimaryBorder,
    outlineOffset: '-4px',
  },
  header: {
    minWidth: '1040px',
    height: densityTokens['--lobe-density-toolbar-height'],
    minHeight: densityTokens['--lobe-density-toolbar-height'],
    color: cssVar.colorTextDescription,
  },
  headerItem: {
    height: '100%',
    paddingBlock: '6px',
    paddingInlineStart: 0,
    paddingInlineEnd: '24px',
  },
  headerItemSortable: {
    cursor: 'pointer',
    userSelect: 'none',
    color: { 'default': null, ':hover': cssVar.colorText },
    borderRadius: { 'default': null, ':focus-visible': cssVar.borderRadiusSM },
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimaryBorder },
    outlineOffset: { 'default': null, ':focus-visible': '-2px' },
  },
  scrollContainer: {
    overflowX: 'auto',
    overflowY: 'hidden',
    flex: '1',
  },
  selectAllHint: {
    position: 'sticky',
    zIndex: 1,
    insetBlockStart: densityTokens['--lobe-density-toolbar-height'],
    minWidth: '1040px',
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
    color: cssVar.colorTextDescription,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
});
