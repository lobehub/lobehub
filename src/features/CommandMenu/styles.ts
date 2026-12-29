import { createStaticStyles, keyframes } from '@lobehub/ui';

import { densityVars } from '@/styles/densityVars';

const slideDown = keyframes`
  from {
    transform: translateY(-20px) scale(0.96);
    opacity: 0;
  }

  to {
    transform: translateY(0) scale(1);
    opacity: 1;
  }
`;

const fadeIn = keyframes`
  from {
    opacity: 0;
  }

  to {
    opacity: 1;
  }
`;

const slideUp = keyframes`
  from {
    transform: translateY(0) scale(1);
    opacity: 1;
  }

  to {
    transform: translateY(-20px) scale(0.96);
    opacity: 0;
  }
`;

const fadeOut = keyframes`
  from {
    opacity: 1;
  }

  to {
    opacity: 0;
  }
`;

const pulse = keyframes`
  0% {
    background-position: 200% 0;
  }

  100% {
    background-position: -200% 0;
  }
`;

export const styles = createStaticStyles(({ css, cssVar }) => ({
  backTag: css`
    cursor: pointer;
    font-size: 12px;
  `,
  chatContainer: css`
    display: flex;
    flex-direction: column;
    gap: ${densityVars.contentGap};
    padding: ${densityVars.cardPadding};
  `,
  chatMessage: css`
    display: flex;
    flex-direction: column;
    gap: 4px;

    padding: ${densityVars.contentGap};
    border-radius: ${cssVar.borderRadius};

    background: ${cssVar.colorBgContainer};
  `,
  chatMessageContent: css`
    font-size: ${densityVars.fontSize};
    line-height: 1.6;
    color: ${cssVar.colorText};
  `,
  chatMessageRole: css`
    font-size: 12px;
    font-weight: 500;
    color: ${cssVar.colorTextSecondary};
  `,
  commandContainer: css`
    display: flex;
    flex-direction: column;
  `,
  commandFooter: css`
    display: flex;
    flex-shrink: 0;
    gap: ${densityVars.sectionGap};
    align-items: center;
    justify-content: center;

    padding-block: calc(${densityVars.sectionGap} - 4px);
    padding-inline: ${densityVars.cardPadding};
    border-block-start: 1px solid ${cssVar.colorBorderSecondary};
  `,
  commandRoot: css`
    overflow: hidden;
    display: flex;
    flex-direction: column;

    width: min(680px, 92vw);
    max-height: min(560px, 76vh);
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorBgElevated};
    box-shadow: ${cssVar.boxShadowSecondary};

    animation: ${slideDown} 0.12s ease-out;

    &[data-closing='true'] {
      animation: ${slideUp} 0.15s ease-out forwards;
    }

    &[data-wide='true'] {
      width: min(1040px, 92vw);
      height: min(620px, 78vh);
      max-height: min(620px, 78vh);

      @media (width <= 819px) {
        width: min(680px, 92vw);
        height: auto;
        max-height: min(560px, 76vh);
      }
    }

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
  contextTag: css`
    font-size: 12px;
  `,
  contextWrapper: css`
    display: flex;
    gap: 8px;
    align-items: center;

    padding-block: 6px;
    padding-inline: ${densityVars.sectionGap};
  `,
  emptyHint: css`
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;

    padding: 24px;

    font-size: ${densityVars.fontSize};
    color: ${cssVar.colorTextTertiary};
    text-align: center;
  `,
  icon: css`
    flex-shrink: 0;
    width: ${densityVars.iconSize};
    height: ${densityVars.iconSize};
    color: ${cssVar.colorTextSecondary};
  `,
  inputWrapper: css`
    display: flex;
    flex-shrink: 0;
    gap: 8px;
    align-items: center;

    padding-block: calc(${densityVars.sectionGap} - 4px);
    padding-inline: ${densityVars.sectionGap};
  `,
  itemContent: css`
    display: flex;
    flex: 1;
    gap: 10px;
    align-items: center;

    min-width: 0;
  `,
  itemContentTop: css`
    align-items: flex-start;
  `,
  itemDescription: css`
    overflow: hidden;

    margin-block-start: 2px;

    font-size: 12px;
    line-height: 1.4;
    color: ${cssVar.colorTextTertiary};
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  itemDescriptionMultiline: css`
    overflow: hidden;
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;

    margin-block-start: 2px;

    font-size: 12px;
    line-height: 1.45;
    color: ${cssVar.colorTextTertiary};
    overflow-wrap: anywhere;
  `,
  itemDetails: css`
    flex: 1;
    min-width: 0;
  `,
  itemIcon: css`
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: ${densityVars.iconSize};
    height: ${densityVars.iconSize};

    color: ${cssVar.colorTextSecondary};
  `,
  itemIconTop: css`
    margin-block-start: 2px;
  `,
  itemLabel: css`
    font-size: ${densityVars.fontSize};
    font-weight: 500;
    line-height: 1.4;
  `,
  itemTitle: css`
    overflow: hidden;

    font-size: ${densityVars.fontSize};
    font-weight: 500;
    line-height: 1.4;
    text-overflow: ellipsis;
    white-space: nowrap;
  `,
  itemType: css`
    flex-shrink: 0;
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: ${cssVar.colorTextTertiary};
    text-transform: capitalize;
  `,
  itemTypeTop: css`
    margin-block-start: 2px;
  `,
  kbd: css`
    display: flex;
    gap: 4px;
    align-items: center;

    font-size: 12px;
    color: ${cssVar.colorTextTertiary};
  `,
  kbdIcon: css`
    width: 14px;
    height: 14px;
    color: ${cssVar.colorTextTertiary};
  `,
  overlay: css`
    position: fixed;
    z-index: 9999;
    inset: 0;

    display: flex;
    align-items: flex-start;
    justify-content: center;

    padding-block-start: 15vh;

    background: ${cssVar.colorBgMask};

    animation: ${fadeIn} 0.1s ease-in-out;

    &[data-closing='true'] {
      animation: ${fadeOut} 0.15s ease-out forwards;
    }
  `,
  splitBody: css`
    overflow: hidden;
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 0;
  `,
  splitDivider: css`
    cursor: col-resize;
    user-select: none;

    position: relative;
    z-index: 2;

    flex: none;

    inline-size: 7px;
    margin-inline: -3px;

    touch-action: none;

    &::after {
      content: '';

      position: absolute;
      inset-block: 0;
      inset-inline-start: 3px;

      inline-size: 1px;

      background: ${cssVar.colorBorderSecondary};

      transition: background 120ms ease;
    }

    &:focus-visible {
      outline: none;
    }

    &:hover::after,
    &[data-dragging='true']::after {
      background: ${cssVar.colorPrimary};
    }

    &:focus-visible::after {
      inset-inline-start: 2.5px;
      inline-size: 2px;
      background: ${cssVar.colorPrimary};
      box-shadow: 0 0 0 2px ${cssVar.colorPrimaryBg};
    }

    @media (width <= 819px) {
      display: none;
    }
  `,
  splitBodyWide: css`
    flex-direction: row;

    @media (width <= 819px) {
      flex-direction: column;
    }
  `,
  skeleton: css`
    height: 16px;
    border-radius: ${cssVar.borderRadiusSM};

    background: linear-gradient(
      90deg,
      ${cssVar.colorFillSecondary} 25%,
      ${cssVar.colorFillTertiary} 50%,
      ${cssVar.colorFillSecondary} 75%
    );
    background-size: 200% 100%;

    animation: ${pulse} 1.5s ease-in-out infinite;
  `,
  skeletonItem: css`
    display: flex;
    gap: ${densityVars.contentGap};
    align-items: center;

    padding-block: ${densityVars.contentGap};
    padding-inline: ${densityVars.cardPadding};
  `,
}));
