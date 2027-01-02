import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const ICON_SIZE = 56;

export const styles = stylex.create({
  authorLink: {
    cursor: 'pointer',
    display: 'inline-flex',
    gap: '4px',
    alignItems: 'center',
    color: cssVar.colorPrimary,
    textDecoration: {
      'default': null,
      ':hover': 'underline',
    },
  },
  code: {
    fontFamily: cssVar.fontFamilyCode,
  },
  detailItem: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  detailLabel: {
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  header: {
    display: 'flex',
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'center',
    borderRadius: '12px',
  },
  icon: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: `${ICON_SIZE}px`,
    height: `${ICON_SIZE}px`,
  },
  introduction: {
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.8,
    color: cssVar.colorText,
  },
  nav: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorder,
  },
  sectionTitle: {
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 600,
    color: cssVar.colorText,
  },
  title: {
    fontSize: '18px',
    fontWeight: 600,
    color: cssVar.colorText,
  },
  trustWarning: {
    fontSize: '12px',
    lineHeight: 1.6,
    color: cssVar.colorTextTertiary,
  },
});
