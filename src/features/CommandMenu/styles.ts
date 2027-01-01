// oxlint-disable-next-line stylex-migration/no-emotion-styles -- cmdk renders its list, group and item parts without a className slot
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';
import { densityVars } from '@/styles/densityVars';

const narrow = '@media (width <= 819px)';

const cardPadding = densityTokens['--lobe-density-card-padding'];
const contentGap = densityTokens['--lobe-density-content-gap'];
const fontSize = densityTokens['--lobe-density-font-size'];
const iconSize = densityTokens['--lobe-density-icon-size'];
const sectionGap = densityTokens['--lobe-density-section-gap'];

const slideDown = stylex.keyframes({
  from: {
    transform: 'translateY(-20px) scale(0.96)',
    opacity: 0,
  },
  to: {
    transform: 'translateY(0) scale(1)',
    opacity: 1,
  },
});

const fadeIn = stylex.keyframes({
  from: {
    opacity: 0,
  },
  to: {
    opacity: 1,
  },
});

const slideUp = stylex.keyframes({
  from: {
    transform: 'translateY(0) scale(1)',
    opacity: 1,
  },
  to: {
    transform: 'translateY(-20px) scale(0.96)',
    opacity: 0,
  },
});

const fadeOut = stylex.keyframes({
  from: {
    opacity: 1,
  },
  to: {
    opacity: 0,
  },
});

const pulse = stylex.keyframes({
  '0%': {
    backgroundPosition: '200% 0',
  },
  '100%': {
    backgroundPosition: '-200% 0',
  },
});

const closing = ':is([data-closing="true"])';
const wide = ':is([data-wide="true"])';
const dragging = ':is([data-dragging="true"])';

export const styles = stylex.create({
  backTag: {
    cursor: 'pointer',
    fontSize: '12px',
  },
  chatContainer: {
    display: 'flex',
    flexDirection: 'column',
    gap: contentGap,
    padding: cardPadding,
  },
  chatMessage: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    padding: contentGap,
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  chatMessageContent: {
    fontSize,
    lineHeight: 1.6,
    color: cssVar.colorText,
  },
  chatMessageRole: {
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorTextSecondary,
  },
  commandContainer: {
    display: 'flex',
    flexDirection: 'column',
  },
  commandFooter: {
    display: 'flex',
    flexShrink: 0,
    gap: sectionGap,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: `calc(${sectionGap} - 4px)`,
    paddingInline: cardPadding,
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  commandRoot: {
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    width: {
      default: 'min(680px, 92vw)',
      [wide]: 'min(1040px, 92vw)',
      [narrow]: { default: 'min(680px, 92vw)', [wide]: 'min(680px, 92vw)' },
    },
    height: {
      default: null,
      [wide]: 'min(620px, 78vh)',
      [narrow]: { default: null, [wide]: 'auto' },
    },
    maxHeight: {
      default: 'min(560px, 76vh)',
      [wide]: 'min(620px, 78vh)',
      [narrow]: { default: 'min(560px, 76vh)', [wide]: 'min(560px, 76vh)' },
    },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
    animationName: { default: slideDown, [closing]: slideUp },
    animationDuration: { default: '0.12s', [closing]: '0.15s' },
    animationTimingFunction: 'ease-out',
    animationFillMode: { default: null, [closing]: 'forwards' },
  },
  contextTag: {
    fontSize: '12px',
  },
  contextWrapper: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '6px',
    paddingInline: sectionGap,
  },
  emptyHint: {
    display: 'flex',
    flex: '1',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '24px',
    fontSize,
    color: cssVar.colorTextTertiary,
    textAlign: 'center',
  },
  icon: {
    flexShrink: 0,
    width: iconSize,
    height: iconSize,
    color: cssVar.colorTextSecondary,
  },
  inputWrapper: {
    display: 'flex',
    flexShrink: 0,
    gap: '8px',
    alignItems: 'center',
    paddingBlock: `calc(${sectionGap} - 4px)`,
    paddingInline: sectionGap,
  },
  itemContent: {
    display: 'flex',
    flex: '1',
    gap: '10px',
    alignItems: 'center',
    minWidth: 0,
  },
  itemContentTop: {
    alignItems: 'flex-start',
  },
  itemDescription: {
    overflow: 'hidden',
    marginBlockStart: '2px',
    fontSize: '12px',
    lineHeight: 1.4,
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  itemDescriptionMultiline: {
    minWidth: 0,
    marginBlockStart: '2px',
    fontSize: '12px',
    lineHeight: 1.45,
    color: cssVar.colorTextTertiary,
  },
  itemDetails: {
    flex: '1',
    minWidth: 0,
  },
  itemIcon: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: iconSize,
    height: iconSize,
    color: cssVar.colorTextSecondary,
  },
  itemIconTop: {
    marginBlockStart: '2px',
  },
  itemLabel: {
    fontSize,
    fontWeight: 500,
    lineHeight: 1.4,
  },
  itemTitle: {
    overflow: 'hidden',
    fontSize,
    fontWeight: 500,
    lineHeight: 1.4,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  itemType: {
    flexShrink: 0,
    fontSize: '11px',
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextTertiary,
    textTransform: 'capitalize',
  },
  itemTypeTop: {
    marginBlockStart: '2px',
  },
  kbd: {
    display: 'flex',
    gap: '4px',
    alignItems: 'center',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  kbdIcon: {
    width: '14px',
    height: '14px',
    color: cssVar.colorTextTertiary,
  },
  overlay: {
    position: 'fixed',
    zIndex: 9999,
    inset: 0,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    paddingBlockStart: '15vh',
    backgroundColor: cssVar.colorBgMask,
    backgroundImage: 'none',
    animationName: { default: fadeIn, [closing]: fadeOut },
    animationDuration: { default: '0.1s', [closing]: '0.15s' },
    animationTimingFunction: { default: 'ease-in-out', [closing]: 'ease-out' },
    animationFillMode: { default: null, [closing]: 'forwards' },
  },
  splitBody: {
    overflow: 'hidden',
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    minHeight: 0,
  },
  splitDivider: {
    'cursor': 'col-resize',
    'userSelect': 'none',
    'position': 'relative',
    'zIndex': 2,
    'flex': 'none',
    'display': { default: null, [narrow]: 'none' },
    'inlineSize': '7px',
    'marginInline': '-3px',
    'touchAction': 'none',
    'outline': { 'default': null, ':focus-visible': 'none' },
    '::after': {
      content: "''",
      position: 'absolute',
      insetBlock: 0,
      insetInlineStart: { 'default': '3px', ':focus-visible': '2.5px' },
      inlineSize: { 'default': '1px', ':focus-visible': '2px' },
      backgroundColor: {
        'default': cssVar.colorBorderSecondary,
        ':hover': cssVar.colorPrimary,
        [dragging]: cssVar.colorPrimary,
        ':focus-visible': cssVar.colorPrimary,
      },
      backgroundImage: 'none',
      boxShadow: { 'default': null, ':focus-visible': `0 0 0 2px ${cssVar.colorPrimaryBg}` },
      transition: 'background 120ms ease',
    },
  },
  splitBodyWide: {
    flexDirection: { default: 'row', [narrow]: 'column' },
  },
  skeleton: {
    height: '16px',
    borderRadius: cssVar.borderRadiusSM,
    backgroundColor: 'transparent',
    backgroundImage: `linear-gradient(90deg, ${cssVar.colorFillSecondary} 25%, ${cssVar.colorFillTertiary} 50%, ${cssVar.colorFillSecondary} 75%)`,
    backgroundSize: '200% 100%',
    animationName: pulse,
    animationDuration: '1.5s',
    animationTimingFunction: 'ease-in-out',
    animationIterationCount: 'infinite',
  },
  skeletonItem: {
    display: 'flex',
    gap: contentGap,
    alignItems: 'center',
    paddingBlock: contentGap,
    paddingInline: cardPadding,
  },
});

/** The cmdk parts inside `styles.commandRoot`; merge both onto the `Command` root. */
export const fallbackStyles = createStaticStyles(({ css, cssVar }) => ({
  commandRoot: css`
    &[data-wide='true'] [cmdk-list] {
      flex: 0 0 var(--cmdk-list-width, 44%);

      min-width: 0;
      height: 100%;
      max-height: none;

      @media (width <= 819px) {
        flex: 1;
        max-height: 400px;
      }
    }

    &[data-wide='true'] [cmdk-list-sizer] {
      display: flex;
      flex-direction: column;
      min-height: 100%;
    }

    [cmdk-input] {
      flex: 1;

      min-width: 0;
      padding: 0;
      border: none;

      font-family: inherit;
      font-size: ${densityVars.pageTitleFontSize};
      color: ${cssVar.colorText};

      background: transparent;
      outline: none;

      &::placeholder {
        color: ${cssVar.colorTextPlaceholder};
      }
    }

    [cmdk-list] {
      overflow-y: auto;
      max-height: 400px;
      padding: 6px;
    }

    [cmdk-empty] {
      padding-block: 32px;
      padding-inline: ${densityVars.cardPadding};

      font-size: ${densityVars.fontSize};
      color: ${cssVar.colorTextTertiary};
      text-align: center;
    }

    [cmdk-item] {
      cursor: pointer;
      user-select: none;

      display: flex;
      gap: 10px;
      align-items: center;

      min-height: ${densityVars.rowHeight};
      padding-block: calc((${densityVars.rowHeight} - 20px) / 2);
      padding-inline: ${densityVars.sectionGap};
      border-radius: ${densityVars.radius};

      color: ${cssVar.colorText};

      transition: all 0.15s ease;

      &[aria-selected='true'] {
        background: ${cssVar.colorBgTextHover};
      }
    }

    [cmdk-group-heading] {
      user-select: none;

      padding-block: 6px;
      padding-inline: ${densityVars.sectionGap};

      font-size: 12px;
      font-weight: 500;
      color: ${cssVar.colorTextSecondary};
    }

    [cmdk-separator] {
      height: 1px;
      margin-block: 4px;
      background: ${cssVar.colorBorderSecondary};
    }
  `,
}));
