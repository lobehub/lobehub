// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the Breadcrumb's ol and each item's crumb node have no slot
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import { densityTokens } from '@/styles/density.stylex';

import { commentCardMarker } from './markers.stylex';

export const styles = stylex.create({
  breadcrumb: {
    overflow: 'hidden',
    minWidth: 0,
  },

  /** `classNames.item` of the Breadcrumb: each <li>. */
  breadcrumbItem: {
    overflow: 'hidden',
    display: 'flex',
    flexShrink: 1,
    alignItems: 'center',
    minWidth: 0,
  },

  /** `classNames.separator` of the Breadcrumb: the aria-hidden chevron. */
  breadcrumbSeparator: {
    overflow: 'visible',
    flexShrink: 0,
    minWidth: 'auto',
    marginInline: '2px',
  },

  subtaskTreeTitle: {
    fontSize: densityTokens['--lobe-density-font-size'],
    color: cssVar.colorTextSecondary,
  },

  /**
   * One line of the activity timeline. The rail is drawn per line so a run of
   * lines joins up; the first and last line of a run only draw their inner
   * half, so the rail starts and ends at a mark.
   */
  activityLine: {
    'position': 'relative',

    /*
     * Fixed 16px start padding puts the 16px mark's centre at 24px (matching
     * the 24px avatar inside 12px-padded cards across both density modes) and
     * keeps the hairline rail at 23.5px dead-centre on every mark.
     */
    'paddingBlock': '4px',
    'paddingInlineStart': '16px',

    '::before': {
      content: '""',

      position: 'absolute',
      insetBlockStart: { 'default': 0, ':first-child': '50%' },
      insetBlockEnd: { 'default': 0, ':last-child': '50%' },
      insetInlineStart: '23.5px',

      display: { 'default': null, ':only-child': 'none' },

      width: '1px',

      backgroundColor: cssVar.colorBorderSecondary,
      backgroundImage: 'none',
    },
  },

  /** The 16px mark on the rail: a type icon or a face. Opaque so it covers the rail. */
  activityMark: {
    position: 'relative',
    zIndex: 1,

    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: '16px',
    height: '16px',
    borderRadius: '50%',

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },

  /** A run of adjacent lines; cancels the feed's card gap so they sit tight. */
  activityTimeline: {
    marginBlock: '-4px',
  },

  activityAvatar: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: '24px',
    height: '24px',
    borderRadius: '50%',

    color: cssVar.colorTextQuaternary,

    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },

  /** Carries `commentCardMarker`: its actions show while it is hovered or holds focus. */
  commentCard: {
    position: 'relative',
  },

  commentActions: {
    position: 'absolute',
    insetBlockStart: '8px',
    insetInlineEnd: '8px',

    opacity: {
      default: 0,
      [stylex.when.ancestor(':hover', commentCardMarker)]: 1,
      [stylex.when.ancestor(':focus-within', commentCardMarker)]: 1,
    },
    transition: 'opacity 0.15s ease',
  },

  profileAuthorName: {
    cursor: 'pointer',
    color: { 'default': null, ':hover': cssVar.colorText },
    transition: 'color 0.15s ease',
  },

  commentInputCard: {
    paddingBlock: '6px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      'default': cssVar.colorBorderSecondary,
      ':hover': cssVar.colorBorder,
      ':focus-within': cssVar.colorBorder,
    },
    borderRadius: cssVar.borderRadiusLG,

    backgroundColor: {
      'default': cssVar.colorBgContainerSecondary,
      ':hover': cssVar.colorBgContainer,
      ':focus-within': cssVar.colorBgContainer,
    },
    backgroundImage: 'none',

    transition: 'background-color 0.15s ease, border-color 0.15s ease',
  },
});

/**
 * The Breadcrumb renders its <ol> and each item's crumb node without a slot,
 * so these rules stay nested under the root class.
 */
export const breadcrumbFallback = createStaticStyles(({ css, cssVar }) => ({
  breadcrumb: css`
    ol {
      flex-wrap: nowrap;
      align-items: center;
      min-width: 0;
    }

    li > :not([aria-hidden='true']) {
      overflow: hidden;
      display: flex;
      align-items: center;

      min-width: 0;
      padding-block: 2px;
      padding-inline: 6px;
      border-radius: ${cssVar.borderRadius};
    }
  `,
}));
