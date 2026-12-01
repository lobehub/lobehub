import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

/**
 * Styles for the admin console workspace surface.
 *
 * Layout follows the device and user lists: rows are the click target, the
 * keyboard focus ring is the same 2px primary outline, and identity cells keep
 * a name and an account on separate lines so long emails truncate rather than
 * push the trailing controls around.
 */
export const styles = stylex.create({
  // ── Workspace list ──────────────────────────────────────────────────────
  /**
   * The card: border, radius and hover wash stay on the wrapper so hovering the
   * trailing menu highlights the same surface. The click and the focus ring
   * live on `listRowButton` inside it — a menu trigger cannot sit inside a
   * `role="button"` element.
   */
  listRow: {
    alignItems: 'center',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillQuaternary,
    },
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 8,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    gap: 8,
    paddingBlock: 4,
    paddingInline: 16,
    transitionDuration: '0.15s',
    transitionProperty: 'background-color',
  },
  /** Only the content area is interactive; the ring hugs it, inset by the card padding. */
  listRowButton: {
    alignItems: 'center',
    borderRadius: 6,
    cursor: 'pointer',
    display: 'flex',
    flex: '1',
    gap: 16,
    justifyContent: 'space-between',
    minWidth: 0,
    outlineColor: cssVar.colorPrimaryBorder,
    outlineOffset: 2,
    outlineStyle: { 'default': 'none', ':focus-visible': 'solid' },
    outlineWidth: { 'default': 0, ':focus-visible': 2 },
    paddingBlock: 8,
  },
  listRowActions: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
  },
  listRowMain: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  listRowStats: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    gap: 16,
  },

  // ── Member list ─────────────────────────────────────────────────────────
  memberRow: {
    alignItems: 'center',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillQuaternary,
    },
    borderRadius: 8,
    display: 'flex',
    gap: 12,
    paddingBlock: 8,
    paddingInline: 12,
    transitionDuration: '0.15s',
    transitionProperty: 'background-color',
  },
  memberText: {
    display: 'flex',
    flexGrow: 1,
    flexDirection: 'column',
    minWidth: 0,
  },
  memberTrailing: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    gap: 8,
  },

  // ── Add-member picker ───────────────────────────────────────────────────
  /**
   * The candidate list scrolls on its own so the search field, the selection
   * summary and the confirm footer stay put while a long roster moves. 240px
   * keeps about four rows visible on a short viewport; 360px caps it on a tall
   * one.
   */
  pickerList: {
    height: 'clamp(240px, calc(100dvh - 420px), 360px)',
    overflowY: 'auto',
    paddingBlock: 4,
    userSelect: 'none',
  },
  pickerRow: {
    alignItems: 'center',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
    borderRadius: cssVar.borderRadius,
    cursor: 'pointer',
    display: 'flex',
    gap: 12,
    marginBlock: 2,
    outlineColor: cssVar.colorPrimaryBorder,
    outlineStyle: { 'default': 'none', ':focus-visible': 'solid' },
    outlineWidth: { 'default': 0, ':focus-visible': 2 },
    paddingBlock: 10,
    paddingInline: 12,
    transitionDuration: '0.15s',
    transitionProperty: 'background-color',
  },
  pickerRowSelected: {
    backgroundColor: cssVar.colorFillQuaternary,
  },
  pickerRowText: {
    display: 'flex',
    flexGrow: 1,
    flexDirection: 'column',
    gap: 2,
    minWidth: 0,
  },
  /** Trailing check, mirroring base-ui Select's item indicator. */
  pickerRowIndicator: {
    alignItems: 'center',
    color: cssVar.colorPrimary,
    display: 'inline-flex',
    flexShrink: 0,
    justifyContent: 'center',
    marginInlineStart: 'auto',
    paddingInlineStart: 8,
  },
  /**
   * Selected people stay visible as chips while the list is searched and
   * scrolled: the checked rows scroll away, and a bare count does not tell the
   * admin whom they are about to add. Capped height keeps a 50-person selection
   * from pushing the list off screen.
   */
  selectionSummary: {
    alignItems: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: 8,
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    maxHeight: 92,
    overflowY: 'auto',
    paddingBlock: 8,
    paddingInline: 10,
  },
  footer: {
    alignItems: 'center',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    display: 'flex',
    gap: 8,
    paddingBlock: 12,
    paddingInline: 16,
  },
  header: {
    display: 'flex',
    gap: 8,
    paddingBlock: 4,
    paddingInline: 16,
  },
});
