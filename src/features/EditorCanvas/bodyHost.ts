import type { CSSProperties } from 'react';

const SHOWN: CSSProperties = { display: 'contents' };
const HIDDEN: CSSProperties = { display: 'none' };

// The virtualized surface places its rows by measuring them. Under display:none
// every row measures zero, so it mounts more rows to fill the viewport, measures
// those at zero too and lays out again until React gives up (#185). Hidden this
// way it keeps its layout box, clipped and invisible, and measures real heights.
const HIDDEN_LAID_OUT: CSSProperties = {
  height: 0,
  overflow: 'hidden',
  pointerEvents: 'none',
  visibility: 'hidden',
};

/** The style of the box holding the document editor while another body shows in its place. */
export const bodyHostStyle = (hidden: boolean, virtualized: boolean): CSSProperties => {
  if (!hidden) return SHOWN;
  return virtualized ? HIDDEN_LAID_OUT : HIDDEN;
};
