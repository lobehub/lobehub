import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  actions: {
    position: 'absolute',
    insetBlockStart: '50%',
    insetInlineEnd: '16px',
    transform: 'translateY(-50%)',
  },
  // lobe-ui's `lobeStaticStylish.active`: merged after `root`, so its hover wins.
  active: {
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorText },
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFill },
    backgroundImage: 'none',
  },
  content: {
    position: 'relative',
    overflow: 'hidden',
    flex: '1',
    alignSelf: 'center',
  },
  date: {
    fontSize: '12px',
    color: cssVar.colorTextPlaceholder,
  },
  desc: {
    width: '100%',
    margin: 0,

    fontSize: '12px',
    lineHeight: 1.2,
    color: cssVar.colorTextDescription,
  },

  pin: {
    position: 'absolute',
    insetBlockStart: '6px',
    insetInlineEnd: '6px',
  },
  // lobe-ui's `lobeStaticStylish.variantBorderless`, then the row's own look.
  root: {
    borderWidth: 'medium',
    borderStyle: 'none',
    borderColor: 'currentcolor',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
    boxShadow: 'none',

    cursor: 'pointer',
    position: 'relative',
    borderRadius: cssVar.borderRadius,
    color: cssVar.colorTextTertiary,
  },

  title: {
    width: '100%',
    margin: 0,

    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    lineHeight: 1.2,
    color: cssVar.colorText,
  },
  triangle: {
    width: '10px',
    height: '10px',
    borderRadius: '2px',

    opacity: 0.5,
    backgroundColor: cssVar.colorPrimaryBorder,
    backgroundImage: 'none',
    clipPath: 'polygon(0% 0%, 100% 0%, 100% 100%)',
  },
});
