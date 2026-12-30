import {
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- mention nodes rendered inside the editor content get no className
  createStaticStyles,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  anchor: {
    cursor: 'pointer',
    paddingBlock: '8px',
    paddingInline: '10px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorder,
    borderTopLeftRadius: 0,
    borderTopRightRadius: cssVar.borderRadius,
    borderBottomRightRadius: cssVar.borderRadius,
    borderBottomLeftRadius: 0,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': cssVar.colorFillQuaternary, ':hover': cssVar.colorFillTertiary },
    backgroundImage: 'none',
  },
  // The quoted message is gone: not a jump target, so hover does not react.
  anchorDisabled: {
    cursor: 'default',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  body: { overflow: 'hidden', flex: '1', minHeight: 0 },
  // The card is the marker that reveals `cardActions` on hover.
  card: {
    position: 'relative',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
  },
  cardActions: {
    position: 'absolute',
    insetBlockStart: '12px',
    insetInlineEnd: 0,
    opacity: {
      'default': 1,
      '@media (hover: hover)': {
        default: 0,
        [stylex.when.ancestor(':hover')]: 1,
        [stylex.when.ancestor(':focus-within')]: 1,
      },
    },
    transition: `opacity ${cssVar.motionDurationFast}`,
  },
  // Independent threads in the list: a hairline between neighbours, none after the last.
  cardDivided: {
    borderBlockStartWidth: { 'default': null, ':not(:first-child)': '1px' },
    borderBlockStartStyle: { 'default': null, ':not(:first-child)': 'solid' },
    borderBlockStartColor: { 'default': null, ':not(:first-child)': cssVar.colorBorderSecondary },
  },
  // Left-aligned under the content; pulled out so the icon lines up with the text column.
  cardFooter: { marginInlineStart: '-8px', color: cssVar.colorTextSecondary },
  composer: {
    flexShrink: 0,
    marginBlockStart: '8px',
    marginBlockEnd: '16px',
    marginInline: '16px',
  },
  composerEditor: { flex: '1', minWidth: 0, paddingBlock: '2px' },
  // One row like a chat app: the input grows with its content, Send sits at its last line.
  composerRow: {
    display: 'flex',
    gap: '8px',
    alignItems: 'flex-end',
    minHeight: '44px',
    paddingBlock: '8px',
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
    paddingInlineEnd: '8px',
  },
  content: { minWidth: 0 },
  deleted: { fontStyle: 'italic', color: cssVar.colorTextTertiary },
  editEditor: {
    paddingBlock: '8px',
    paddingInline: '10px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: { 'default': cssVar.colorBorder, ':focus-within': cssVar.colorPrimary },
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  edited: { color: cssVar.colorTextTertiary },
  empty: { flex: '1', minHeight: '240px' },
  list: {
    overflowY: 'auto',
    overscrollBehavior: 'contain',
    flex: '1',
    minHeight: 0,
    paddingInline: densityTokens['--lobe-density-card-padding'],
  },
  moderatedContent: { opacity: 0.62 },
  // "3 replies" followed by a rule: the one line that separates the comment from its replies.
  repliesDivider: {
    'display': 'flex',
    'gap': densityTokens['--lobe-density-content-gap'],
    'alignItems': 'center',
    'marginBlock': '4px',
    'fontSize': '12px',
    'color': cssVar.colorTextTertiary,
    '::after': {
      content: "''",
      flex: '1',
      height: '1px',
      backgroundColor: cssVar.colorBorderSecondary,
    },
  },
});

export const fallbackStyles = createStaticStyles(({ css }) => ({
  /**
   * Mentions render as plain coloured text here, so the chip's own inset would
   * push a line-leading mention off the text column.
   */
  content: css`
    .editor_mention {
      margin-inline: 0;
      padding-inline: 0;
    }
  `,
}));
