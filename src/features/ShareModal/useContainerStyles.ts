// oxlint-disable-next-line stylex-migration/no-emotion-styles -- react-pdf renders its document and page DOM without slots
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

export const styles = stylex.create({
  preview: {
    overflow: 'hidden',

    width: '100%',
    maxWidth: 'var(--preview-max-width, none)',
    minHeight: '100%',
    margin: 'var(--preview-margin,0 auto)',
    borderStartStartRadius: cssVar.borderRadiusLG,
    borderStartEndRadius: cssVar.borderRadiusLG,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
    boxShadow: `0 0 0 1px ${cssVar.colorFillTertiary}, 0 8px 24px color-mix(in srgb, ${cssVar.colorText} 8%, transparent)`,
  },
  previewNarrow: {
    '--preview-max-width': '480px',
  },
  previewText: {
    '--preview-max-width': '720px',
  },
  previewWide: {
    '--preview-max-width': '880px',
  },
});

export const fallback = createStaticStyles(({ css }) => ({
  preview: css`
    /* stylelint-disable selector-class-pattern */
    .react-pdf__Document *,
    .react-pdf__Page * {
      pointer-events: none;
    }
    /* stylelint-enable selector-class-pattern */
  `,
}));
