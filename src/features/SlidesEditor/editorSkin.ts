// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the editor's own slide strip, stage and notes take no class or style
import { createStaticStyles } from '@lobehub/ui';

/**
 * The kernel's React editor draws its slide strip, stage and speaker notes with
 * inline styles, so these rules need `!important`. They hang on the hooks the
 * pinned version ships (`data-*`, roles); re-check them when upgrading it.
 */
export const editorSkin = createStaticStyles(({ css, cssVar }) => ({
  root: css`
    [data-testid='pptx-worker-editor'] {
      font: inherit !important;
      color: ${cssVar.colorText} !important;
    }

    [data-pptx-slide-strip] {
      width: 176px !important;
      padding: 8px !important;
      border-color: ${cssVar.colorBorderSecondary} !important;
      background: ${cssVar.colorBgContainer} !important;
    }

    [data-pptx-compact] [data-pptx-slide-strip] {
      width: auto !important;
    }

    /* Adding and deleting slides lives in the toolbar and the context menu. */
    [data-pptx-slide-strip] > div:has(> button) {
      display: none !important;
    }

    button[data-slide-id] {
      margin-block-end: 4px !important;
      padding: 6px !important;
      border: none !important;
      border-radius: ${cssVar.borderRadius} !important;
      font: inherit !important;
    }

    button[data-slide-id]:hover {
      background: ${cssVar.colorFillTertiary} !important;
    }

    button[data-slide-id][aria-current='page'] {
      background: ${cssVar.colorFillSecondary} !important;
    }

    button[data-slide-id] > span:first-child {
      font-variant-numeric: tabular-nums;
      color: ${cssVar.colorTextTertiary} !important;
    }

    /* While a suggestion is compared, the strip lists its slides instead. */
    [data-testid='pptx-proposal-slide-strip'] > [data-slide-id] {
      display: flex !important;
      gap: 6px !important;
      align-items: flex-start !important;
      width: 100% !important;
    }

    [data-testid='pptx-proposal-slide-strip'] canvas {
      flex: none;
      border-radius: 4px;
      box-shadow: 0 0 0 1px ${cssVar.colorBorderSecondary};
    }

    [data-testid='pptx-proposal-slide-inserted'] canvas {
      box-shadow: 0 0 0 1px ${cssVar.colorSuccess};
    }

    [data-testid='pptx-proposal-slide-strip'] > [data-slide-id] > span + canvas + span {
      display: none !important;
    }

    button[data-slide-id] > span:last-child:not(:first-child) {
      overflow: hidden;
      border-radius: 4px;
      box-shadow: 0 0 0 1px ${cssVar.colorBorderSecondary} !important;
    }

    [role='application'] {
      background: ${cssVar.colorBgLayout} !important;
    }

    [data-testid='pptx-slide-canvas'] {
      box-shadow: ${cssVar.boxShadowTertiary} !important;
    }

    [data-testid='pptx-proposal-canvas-target'] {
      border-color: ${cssVar.colorInfo} !important;
      border-radius: 2px;
    }

    [data-testid='pptx-proposal-canvas-target'] > span {
      z-index: 1;
      border-radius: 4px;
      color: ${cssVar.colorInfo} !important;
      background: ${cssVar.colorInfoBg} !important;
    }

    /* The dashed outline says "added"; labels on every box would cover the text. */
    [data-testid='pptx-proposal-canvas-target'][data-shape-change='inserted']:not(
        :hover,
        :focus-visible
      )
      > span {
      display: none !important;
    }

    /* A page that is new as a whole is shown the way it will look. */
    &:has([data-testid='pptx-proposal-slide-inserted'][aria-current='page'])
      [data-testid='pptx-proposal-canvas-target'] {
      display: none !important;
    }

    label:has(> [data-testid='pptx-notes-textarea']) {
      gap: 4px !important;
      padding: 8px 12px !important;
      border-color: ${cssVar.colorBorderSecondary} !important;
      background: ${cssVar.colorBgContainer} !important;
    }

    label:has(> [data-testid='pptx-notes-textarea']) > span {
      font-size: 12px !important;
      font-weight: 400 !important;
      color: ${cssVar.colorTextSecondary} !important;
      text-transform: none !important;
      letter-spacing: normal !important;
    }

    [data-testid='pptx-notes-textarea'] {
      height: 48px !important;
      padding: 0 !important;
      border: none !important;
      font: inherit !important;
      font-size: 13px !important;
      color: ${cssVar.colorText} !important;
      background: transparent !important;
    }

    [data-testid='pptx-notes-textarea']::placeholder {
      color: ${cssVar.colorTextQuaternary};
    }
  `,
}));
