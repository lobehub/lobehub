/** Marks the elements that count as one column each. */
export const SCROLL_COLUMN_ATTRIBUTE = 'data-scroll-column';

interface Span {
  left: number;
  right: number;
}

/** Columns the reader cannot make out: less than half of each is inside the viewport. */
export const countHiddenColumns = (viewport: Span, columns: Span[]) => {
  let after = 0;
  let before = 0;
  for (const { left, right } of columns) {
    const center = (left + right) / 2;
    if (center > viewport.right) after += 1;
    else if (center < viewport.left) before += 1;
  }
  return { after, before };
};

/** Distance from one column to the next, or the viewport's width when there is only one. */
export const columnStep = (viewport: Span, columns: Span[]): number =>
  columns.length > 1 ? Math.abs(columns[1].left - columns[0].left) : viewport.right - viewport.left;
