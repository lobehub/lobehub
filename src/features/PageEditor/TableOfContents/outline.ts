import type { TocItem } from '@lobehub/editor';

/** Up to this many headings the rail draws every one of them. */
export const FULL_RAIL_MAX = 25;
/** A longer outline draws this many lines around the active heading. */
export const RAIL_WINDOW = 13;

export interface RailRange {
  end: number;
  start: number;
  /** The rail shows part of the outline: more headings sit before or after it. */
  windowed: boolean;
}

/**
 * The headings the rail draws. One line per heading stops fitting the pane past a
 * few dozen headings (a 360-heading page drew a 4,300px rail, cut off at both
 * ends), so a long outline draws a window that follows the active heading.
 */
export const railRange = (count: number, activeIndex: number): RailRange => {
  if (count <= FULL_RAIL_MAX) return { end: count, start: 0, windowed: false };

  const active = Math.max(activeIndex, 0);
  const start = Math.min(Math.max(active - Math.floor(RAIL_WINDOW / 2), 0), count - RAIL_WINDOW);
  return { end: start + RAIL_WINDOW, start, windowed: true };
};

/** Headings whose title contains the query, ignoring case; every heading for an empty one. */
export const filterHeadings = (headings: TocItem[], query: string): TocItem[] => {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return headings;
  return headings.filter(({ title }) => title.toLocaleLowerCase().includes(needle));
};
