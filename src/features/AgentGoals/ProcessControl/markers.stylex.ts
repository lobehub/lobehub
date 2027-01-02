import * as stylex from '@stylexjs/stylex';

/** Hovering an acceptance level row reveals its hover-only sign-off. */
export const acceptanceLevelRowMarker = stylex.defineMarker();

/** A node card's status row; the head right after it keeps snug beneath it. */
export const graphStatusRowMarker = stylex.defineMarker();

/** Each row of a result-trail list; a row after another draws the rule above itself. */
export const trailRowMarker = stylex.defineMarker();
