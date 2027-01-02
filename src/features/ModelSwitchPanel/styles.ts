// oxlint-disable-next-line stylex-migration/no-emotion-styles -- DropdownMenuTrigger merges the trigger class onto the caller's own child element (and its svg icons), which this module does not render; the caller's StyleX (SelectorTrigger display: flex) must keep winning over it
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

const COMPACT = ':is(html[data-density="compact"] *)';

export const fallbackStyles = createStaticStyles(({ css }) => ({
  trigger: css`
    display: inline-flex;
    outline: none;

    /* SVG icons (from @lobehub/icons IconAvatar) can receive focus when dropdown closes,
       causing an unwanted blue outline ring */
    svg:focus {
      outline: none;
    }
  `,
}));

export const styles = stylex.create({
  container: {
    pointerEvents: 'auto',
    userSelect: 'none',
    overflow: 'hidden',
    paddingBlockStart: '0 !important',
    paddingBlockEnd: '0 !important',
    paddingInlineStart: '0 !important',
    paddingInlineEnd: '0 !important',
  },
  detailPopup: {
    userSelect: 'none',
    overscrollBehavior: 'contain',
    width: '400px',
  },
  dropdownMenu: {
    userSelect: 'none',
  },
  // The menu items of a dropdownMenu popup.
  dropdownMenuItem: {
    minHeight: { default: null, [COMPACT]: densityTokens['--lobe-density-control-height'] },
    marginBlock: '1px',
    marginInline: '4px',
    paddingBlock: {
      default: '8px',
      [COMPACT]: `calc((${densityTokens['--lobe-density-control-height']} - 20px) / 2)`,
    },
    paddingInline: '8px',
    borderRadius: {
      default: cssVar.borderRadiusSM,
      [COMPACT]: densityTokens['--lobe-density-radius'],
    },
    fontSize: { default: null, [COMPACT]: densityTokens['--lobe-density-font-size'] },
    lineHeight: { default: null, [COMPACT]: '20px' },
  },
  list: {
    position: 'relative',
    overflowX: 'hidden',
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    width: '100%',
  },
  menuItem: {
    cursor: 'pointer',
    position: 'relative',
    gap: '8px',
    alignItems: 'center',
    minHeight: { default: null, [COMPACT]: densityTokens['--lobe-density-control-height'] },
    marginBlock: '1px',
    marginInline: '4px',
    paddingBlock: {
      default: '8px',
      [COMPACT]: `calc((${densityTokens['--lobe-density-control-height']} - 20px) / 2)`,
    },
    paddingInline: '8px',
    borderRadius: {
      default: cssVar.borderRadiusSM,
      [COMPACT]: densityTokens['--lobe-density-radius'],
    },
    fontSize: { default: null, [COMPACT]: densityTokens['--lobe-density-font-size'] },
    lineHeight: { default: null, [COMPACT]: '20px' },
  },
  rowTrigger: {
    minHeight: { default: null, [COMPACT]: densityTokens['--lobe-density-control-height'] },
    paddingBlock: {
      default: '8px',
      [COMPACT]: `calc((${densityTokens['--lobe-density-control-height']} - 20px) / 2)`,
    },
    paddingInline: '8px',
    borderRadius: { default: null, [COMPACT]: densityTokens['--lobe-density-radius'] },
    fontSize: { default: null, [COMPACT]: densityTokens['--lobe-density-font-size'] },
    lineHeight: { default: null, [COMPACT]: '20px' },
  },
  // A listed model the viewer cannot pick: dimmed, and no pointer since a click does nothing.
  rowDisabled: {
    cursor: 'not-allowed',
    opacity: 0.5,
  },
  menuItemActive: {
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  footer: {
    // colorBorderSecondary equals the popup background in dark theme, so it would not show
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorSplit,
  },
  toolbar: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
});
