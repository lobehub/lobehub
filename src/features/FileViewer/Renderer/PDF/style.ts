import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

export const styles = stylex.create({
  container: {
    height: '100%',
    minHeight: 0,
    overflow: 'hidden',
    backgroundColor: cssVar.colorBgLayout,
  },
  document: { height: '100%' },
  row: { marginInline: 'auto', paddingBlockEnd: '12px' },
  page: {
    overflow: 'hidden',
    borderRadius: '4px',
    boxShadow: cssVar.boxShadowTertiary,
  },
});
