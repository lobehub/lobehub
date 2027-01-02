'use client';

// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the rail's hover / :has(:focus-visible) reveal of every label; as a StyleX ancestor condition it would end a :has() in a universal selector
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type RefObject } from 'react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { MIN_RAIL_ANCHORS } from './resultAnchors';
import { RAIL_ROW, RAIL_TOP, useResultAnchorRail } from './useResultAnchorRail';

/**
 * A scroll rail for the long 结果交付 page. At rest it is a column of ticks in
 * the page's right padding — one per section, shorter ones for the deliverable
 * groups inside 交付物 — with the section being read highlighted. Hovering it,
 * or tabbing to it, opens the section names; clicking one scrolls there.
 *
 * What it knows about the page comes from useResultAnchorRail; this file is the
 * column that draws it.
 */

// Hover, or keyboard focus: a click leaves focus behind, and an open panel
// that outlives the gesture would cover the page it just navigated.
const RAIL_OPEN_HOVER = ':hover';
const RAIL_OPEN_FOCUS = ':has(:focus-visible)';

const styles = stylex.create({
  host: {
    position: 'sticky',
    zIndex: 10,
    height: 0,
  },
  item: {
    cursor: 'pointer',
    display: 'flex',
    gap: '10px',
    alignItems: 'center',
    justifyContent: 'flex-end',
    width: '100%',
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    color: cssVar.colorTextTertiary,
    textAlign: 'end',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
    outlineWidth: { 'default': null, ':focus-visible': '2px' },
    outlineStyle: { 'default': null, ':focus-visible': 'solid' },
    outlineColor: { 'default': null, ':focus-visible': cssVar.colorPrimary },
    outlineOffset: { 'default': null, ':focus-visible': '2px' },
  },
  itemActive: {
    color: cssVar.colorText,
  },
  label: {
    overflow: 'hidden',
    flex: '1',
    maxWidth: '240px',
    fontSize: '12px',
    textAlign: 'start',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  labelChild: {
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
  },
  rail: {
    position: 'absolute',
    insetBlockStart: 0,
    insetInlineEnd: '-16px',
    overflowX: 'hidden',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-end',
    paddingBlock: '6px',
    /* The end padding must not change when the labels open: the ticks are
       anchored to this edge, and a tick that moves out from under the pointer
       between hover and click is a click that goes nowhere. */
    paddingInlineStart: {
      default: '2px',
      [RAIL_OPEN_HOVER]: densityTokens['--lobe-density-content-gap'],
      [RAIL_OPEN_FOCUS]: densityTokens['--lobe-density-content-gap'],
    },
    paddingInlineEnd: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: {
      default: 'transparent',
      [RAIL_OPEN_HOVER]: cssVar.colorBorderSecondary,
      [RAIL_OPEN_FOCUS]: cssVar.colorBorderSecondary,
    },
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: {
      default: null,
      [RAIL_OPEN_HOVER]: cssVar.colorBgElevated,
      [RAIL_OPEN_FOCUS]: cssVar.colorBgElevated,
    },
    backgroundImage: {
      default: null,
      [RAIL_OPEN_HOVER]: 'none',
      [RAIL_OPEN_FOCUS]: 'none',
    },
    boxShadow: {
      default: null,
      [RAIL_OPEN_HOVER]: cssVar.boxShadowSecondary,
      [RAIL_OPEN_FOCUS]: cssVar.boxShadowSecondary,
    },
    transition: `background 0.15s ${cssVar.motionEaseOut}, box-shadow 0.15s ${cssVar.motionEaseOut}`,
  },
  tick: {
    flex: 'none',
    width: '12px',
    height: '2px',
    borderRadius: '1px',
    backgroundColor: cssVar.colorFill,
    backgroundImage: 'none',
  },
  tickActive: {
    backgroundColor: cssVar.colorText,
  },
  tickChild: {
    width: '7px',
  },
});

/**
 * The labels open on the rail's hover or keyboard focus. As a StyleX ancestor
 * condition the focus half compiles to `:where(.marker:has(:focus-visible) *)`,
 * a :has() ending in a universal selector that restyles the whole page on every
 * DOM insertion, so the reveal keeps its original nested rule. The label's
 * `display: none` stays beside it: a StyleX one would outrank the reveal.
 */
const fallback = createStaticStyles(({ css }) => ({
  label: css`
    display: none;
  `,
  rail: css`
    &:hover,
    &:has(:focus-visible) {
      .result-anchor-label {
        display: block;
      }
    }
  `,
}));

// RAIL_TOP / RAIL_ROW are imported from a plain module, which stylex.create
// cannot read: they go inline, the one place nothing else sets them.
const HOST_INLINE = { insetBlockStart: RAIL_TOP };
const RAIL_MAX_HEIGHT = `calc(100vh - ${RAIL_TOP * 2}px)`;
/* Fixed, not a minimum: a row that grows taller when the labels open slides
   every tick below it out from under the pointer between hover and click. */
const ITEM_INLINE = { height: RAIL_ROW };
/* Matches the row height, so opening the labels changes nothing vertically. */
const LABEL_INLINE = { lineHeight: `${RAIL_ROW}px` };

interface ResultAnchorRailProps {
  rootRef: RefObject<HTMLElement | null>;
}

const ResultAnchorRail = ({ rootRef }: ResultAnchorRailProps) => {
  const { t } = useTranslation('chat');
  const { active, anchors, edge, hostRef, jumpTo } = useResultAnchorRail({ rootRef });

  if (anchors.length < MIN_RAIL_ANCHORS) return null;

  return (
    <div {...sx(styles.host, HOST_INLINE)} ref={hostRef}>
      <nav
        aria-label={t('goalProcess.result.nav.label')}
        data-testid={'goal-result-anchor-rail'}
        {...sx(styles.rail, fallback.rail, { insetInlineEnd: edge, maxHeight: RAIL_MAX_HEIGHT })}
      >
        {anchors.map((anchor, index) => {
          const isActive = index === active;
          return (
            <button
              aria-current={isActive ? 'location' : undefined}
              aria-label={anchor.label}
              {...sx(styles.item, isActive && styles.itemActive, ITEM_INLINE)}
              key={anchor.id}
              type={'button'}
              onClick={() => jumpTo(anchor.id)}
            >
              <span
                {...sx(
                  styles.label,
                  anchor.level === 1 && styles.labelChild,
                  'result-anchor-label',
                  fallback.label,
                  LABEL_INLINE,
                )}
              >
                {anchor.label}
              </span>
              <span
                {...stylex.props(
                  styles.tick,
                  anchor.level === 1 && styles.tickChild,
                  isActive && styles.tickActive,
                )}
              />
            </button>
          );
        })}
      </nav>
    </div>
  );
};

export default ResultAnchorRail;
