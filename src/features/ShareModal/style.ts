// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the footer actions are caller-provided children and the toolbar's scrollbar pseudo-elements have no slot
import { createStaticStyles, responsive } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import { media } from '@lobehub/ui/stylex/media.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export { fallback as containerFallback, styles as containerStyles } from './useContainerStyles';

export const styles = stylex.create({
  footer: {
    flex: 'none',
    gap: '8px',
    flexDirection: { default: null, [media.sm]: 'column' },
    alignItems: { default: null, [media.sm]: 'stretch' },

    minHeight: '64px',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingBlockEnd: { default: null, [media.sm]: densityTokens['--lobe-density-card-padding'] },
    paddingInlineStart: {
      default: '20px',
      [media.sm]: densityTokens['--lobe-density-card-padding'],
    },
    paddingInlineEnd: { default: '16px', [media.sm]: densityTokens['--lobe-density-card-padding'] },
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  meta: {
    overflow: 'hidden',
    flex: '1',

    fontSize: '12px',
    color: cssVar.colorTextDescription,
    textAlign: { default: null, [media.sm]: 'center' },
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  stage: {
    position: 'relative',

    overflow: 'auto',
    flex: '1',

    minHeight: 0,
    paddingBlockStart: {
      default: '24px',
      [media.sm]: densityTokens['--lobe-density-card-padding'],
    },
    paddingBlockEnd: 0,
    paddingInline: { default: '32px', [media.sm]: densityTokens['--lobe-density-card-padding'] },

    backgroundColor: cssVar.colorBgLayout,
    backgroundImage: 'none',
  },
  toolbar: {
    overflowX: 'auto',
    flex: 'none',
    flexWrap: { default: null, [media.sm]: 'wrap' },
    gap: '6px',

    minHeight: '48px',
    paddingBlock: { default: null, [media.sm]: '8px' },
    paddingInline: densityTokens['--lobe-density-card-padding'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,

    whiteSpace: { default: 'nowrap', [media.sm]: 'normal' },
  },
  toolbarDivider: {
    display: { default: null, [media.sm]: 'none' },
    flex: 'none',

    width: '1px',
    height: '18px',
    marginInline: '6px',

    backgroundColor: cssVar.colorBorder,
    backgroundImage: 'none',
  },
});

export const fallback = createStaticStyles(({ css }) => ({
  footerActions: css`
    ${responsive.sm} {
      > * {
        flex: 1;
      }
    }
  `,
  toolbar: css`
    ::-webkit-scrollbar {
      display: none;
    }
  `,
}));
