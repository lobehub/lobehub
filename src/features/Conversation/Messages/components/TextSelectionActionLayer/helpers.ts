export interface SelectionToolbarPosition {
  left: number;
  top: number;
}

const TOOLBAR_OFFSET = 12;
const VIEWPORT_MARGIN = 12;
const LINE_TOP_TOLERANCE = 3;

export const getSelectionToolbarPosition = (
  rect: DOMRect,
  viewportWidth: number,
): SelectionToolbarPosition => {
  const center = rect.left + rect.width / 2;

  return {
    left: Math.min(Math.max(center, VIEWPORT_MARGIN), viewportWidth - VIEWPORT_MARGIN),
    top: Math.max(rect.top - TOOLBAR_OFFSET, VIEWPORT_MARGIN),
  };
};

const mergeRects = (rects: DOMRect[]): DOMRect => {
  const left = Math.min(...rects.map((rect) => rect.left));
  const right = Math.max(...rects.map((rect) => rect.right));
  const top = Math.min(...rects.map((rect) => rect.top));
  const bottom = Math.max(...rects.map((rect) => rect.bottom));

  return DOMRect.fromRect({
    height: bottom - top,
    width: right - left,
    x: left,
    y: top,
  });
};

export const getRangeFirstLineRect = (range: Range): DOMRect | undefined => {
  const rects = [...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0);

  if (rects.length === 0) {
    const rect = range.getBoundingClientRect();
    return rect.width > 0 || rect.height > 0 ? rect : undefined;
  }

  const firstTop = Math.min(...rects.map((rect) => rect.top));
  const firstLineRects = rects.filter(
    (rect) => Math.abs(rect.top - firstTop) <= LINE_TOP_TOLERANCE,
  );

  return mergeRects(firstLineRects);
};

const SURROUNDING_BLOCK = 'p, li, blockquote, pre, td, th, h1, h2, h3, h4, h5, h6';
const SURROUNDING_MAX_CHARS = 600;

const collapseWhitespace = (text: string) => text.replaceAll(/\s+/g, ' ').trim();

export const getSurroundingText = (
  range: Range,
  root: Element,
  maxChars = SURROUNDING_MAX_CHARS,
): string => {
  const ancestor = range.commonAncestorContainer;
  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  const block = element?.closest(SURROUNDING_BLOCK);
  const container = [block, element].find((node) => node && root.contains(node)) ?? root;

  const text = collapseWhitespace(container.textContent ?? '');
  if (text.length <= maxChars) return text;

  const selected = collapseWhitespace(range.toString());
  const at = Math.max(0, text.indexOf(selected));
  const start = Math.min(
    Math.max(0, at - Math.floor((maxChars - selected.length) / 2)),
    text.length - maxChars,
  );
  return text.slice(start, start + maxChars);
};
