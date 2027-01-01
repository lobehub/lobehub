// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the rendered Markdown paragraphs take no className
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  // Footer hosting the approve / reject actions (portal target). Hidden until
  // the Intervention component fills it.
  actions: {
    display: { 'default': null, ':empty': 'none' },
    paddingBlockStart: '8px',
    paddingBlockEnd: '12px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 92%, ${cssVar.colorFillSecondary})`,
    backgroundImage: 'none',
  },
  // Goal cards' footer: the dismiss text button on the left, the form's own
  // actions (portal target) filling the rest.
  goalActions: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlockStart: '8px',
    paddingBlockEnd: '12px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 92%, ${cssVar.colorFillSecondary})`,
    backgroundImage: 'none',
  },
  reviewSummary: {
    paddingBlockStart: '4px',
    paddingBlockEnd: '8px',
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
  },
  goalActionsSlot: {
    flex: '1',
    minWidth: 0,
  },
  card: {
    pointerEvents: 'auto',
    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  content: {
    overflowY: 'auto',
    flex: '1',
    minHeight: 0,
    maxHeight: '42vh',
    paddingBlockStart: '6px',
    paddingBlockEnd: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
  header: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
  headerMeta: {
    overflow: 'hidden',
    flex: '1',
    minWidth: 0,
  },
  headerSubtitle: {
    overflow: 'hidden',
    display: 'flex',
    gap: '8px',
    alignItems: 'baseline',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // The name a subtitle leads with (the agent, or the goal's own title).
  headerSubtitleName: {
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    color: cssVar.colorText,
  },
  headerTitle: {
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    fontWeight: 600,
    color: cssVar.colorText,
    overflowWrap: 'anywhere',
  },
  // "+N more pending" hint shown when several conversations are waiting; only
  // the top card is actionable at once.
  moreHint: {
    pointerEvents: 'auto',
    alignSelf: 'center',
    paddingBlock: '2px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  // Collapsed "dynamic island" pill.
  pill: {
    pointerEvents: 'auto',
    cursor: 'pointer',
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    height: '36px',
    paddingInline: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '999px',
    fontSize: '13px',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
    boxShadow: cssVar.boxShadowSecondary,
  },
  pillDot: {
    flexShrink: 0,
    width: '7px',
    height: '7px',
    borderRadius: '999px',
    backgroundColor: cssVar.colorPrimary,
    backgroundImage: 'none',
  },
  stack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '10px',
    width: '100%',
  },
  // The user request that triggered the tool call — context for the approval.
  // Rendered with the same Markdown component as the User chat bubble, so
  // formatting / skill tags read consistently. A long request scrolls inside a
  // capped body rather than hard-truncating, so the full context stays reachable.
  requestContext: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    paddingBlockStart: '4px',
    paddingBlockEnd: '12px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  userRequestBody: {
    overflowY: 'auto',
    maxHeight: '120px',
  },
  // Top-center fixed wrapper. The wrapper ignores pointer events so it never
  // blocks the page; only the cards / pill re-enable them.
  wrapper: {
    pointerEvents: 'none',
    position: 'fixed',
    zIndex: 1000,
    insetBlockStart: 'var(--global-approval-top, 16px)',
    insetInlineStart: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    width: 'min(640px, 92vw)',
  },
});

export const fallback = createStaticStyles(({ css }) => ({
  userRequestBody: css`
    /* Trim the Markdown block's outer margins so it sits flush in the strip. */
    p:first-child {
      margin-block-start: 0;
    }

    p:last-child {
      margin-block-end: 0;
    }
  `,
}));
