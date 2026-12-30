/**
 * Literal find over rendered text, painted through the CSS Custom Highlight
 * API: a highlight range owns no DOM, so it survives views that re-render
 * underneath it (virtualized lists, streaming rows, rich-text editors) and is
 * simply rebuilt from what is on screen.
 */

/**
 * Asks whatever clamps a range (a "show more" preview) to open up when the
 * range is cut off. Dispatched by find when it lands on a match; a clamp
 * listens on its own root, so hosts need no wiring. `detail` is the range's
 * on-screen box, so the clamp can tell a clipped match from a visible one.
 */
export const REVEAL_IN_PAGE_EVENT = 'lobe:reveal-in-page';

export type RevealInPageEvent = CustomEvent<{ bottom: number; top: number }>;

export const requestReveal = (range: Range) => {
  const element = range.startContainer.parentElement;
  if (!element || typeof range.getBoundingClientRect !== 'function') return;
  const { bottom, top } = range.getBoundingClientRect();
  element.dispatchEvent(
    new CustomEvent(REVEAL_IN_PAGE_EVENT, { bubbles: true, detail: { bottom, top } }),
  );
};

/**
 * `[start, end)` offsets in `text` of every case-insensitive occurrence of an
 * already lower-cased `needle`. Lower-casing can change a character's length
 * (`İ` becomes two code units), so matching runs on the folded text and maps
 * each hit back to original offsets. A hit that starts or ends inside one
 * folded character is dropped; the rest of the text still matches.
 */
export const findFoldedMatches = (text: string, needle: string): [number, number][] => {
  if (!needle) return [];

  let folded = '';
  // For each folded code unit: the original offset of the character it came
  // from, and of the character after it.
  const starts: number[] = [];
  const ends: number[] = [];
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index)!);
    const lower = char.toLowerCase();
    for (let unit = 0; unit < lower.length; unit++) {
      starts.push(index);
      ends.push(index + char.length);
    }
    folded += lower;
    index += char.length;
  }

  const matches: [number, number][] = [];
  for (let index = folded.indexOf(needle); index !== -1;) {
    const last = index + needle.length - 1;
    const startsOnBoundary = index === 0 || starts[index - 1] !== starts[index];
    const endsOnBoundary = last === folded.length - 1 || starts[last + 1] !== starts[last];
    if (startsOnBoundary && endsOnBoundary) {
      matches.push([starts[index], ends[last]]);
      index = folded.indexOf(needle, index + needle.length);
    } else {
      index = folded.indexOf(needle, index + 1);
    }
  }
  return matches;
};

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'BR',
  'BUTTON',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TD',
  'TH',
  'TR',
  'UL',
]);

const SKIPPED_TAGS = new Set(['INPUT', 'NOSCRIPT', 'SCRIPT', 'STYLE', 'TEMPLATE', 'TEXTAREA']);

interface TextRunSegment {
  domStart: number;
  end: number;
  node: Text;
  start: number;
}

const isSkippedElement = (element: Element, includeEditable: boolean): boolean => {
  if (SKIPPED_TAGS.has(element.tagName)) return true;
  if (element instanceof HTMLElement) {
    if (element.hidden || element.style.display === 'none') return true;
    if (!includeEditable && element.isContentEditable) return true;
  }
  return false;
};

const MODAL_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"], [role="alertdialog"]';

/**
 * Returns true when `host` sits behind an active modal dialog or inside an
 * inert / hidden subtree, so background Mod+F listeners yield to the overlay.
 * When `host` is unmounted (`null`), still yield if any modal dialog is open.
 */
export const isElementInertOrObscured = (host: HTMLElement | null): boolean => {
  if (!host) {
    return (
      typeof document !== 'undefined' && Boolean(document.querySelector(MODAL_DIALOG_SELECTOR))
    );
  }
  if (host.closest('[inert], [data-base-ui-inert], [aria-hidden="true"]')) return true;

  const dialogs = host.ownerDocument.querySelectorAll(MODAL_DIALOG_SELECTOR);
  for (const dialog of dialogs) {
    if (!dialog.contains(host) && !host.contains(dialog)) return true;
  }
  return false;
};

export const supportsHighlightApi = () =>
  typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';

export interface FindKeywordRangesOptions {
  /**
   * Also match text inside `contenteditable` regions. Off by default: a chat
   * composer is not content. Pages whose content *is* an editor (a task's
   * instruction) turn it on.
   */
  includeEditable?: boolean;
}

/**
 * Ranges of every case-insensitive `keyword` occurrence in the text under `root`.
 *
 * Contiguous inline text nodes (e.g. `<strong>`, `<code>`, `<a>`) inside the
 * same block share one searchable run so phrases spanning inline formatting
 * match, while block boundaries (`<p>`, `<td>`, `<br>`, etc.) flush the run so
 * separate blocks never concatenate.
 */
export const findKeywordRanges = (
  root: Node,
  keyword: string,
  { includeEditable = false }: FindKeywordRangesOptions = {},
): Range[] => {
  // Lexical injects U+FEFF sentinel characters around inline code (`<ne-content>`),
  // so strip them from both the search needle and the collected text run.
  const needle = keyword.replaceAll('\uFEFF', '').trim().toLowerCase();
  const document = root.ownerDocument;
  if (!needle || !document) return [];
  if (root instanceof Element && isSkippedElement(root, includeEditable)) return [];

  const ranges: Range[] = [];
  let segments: TextRunSegment[] = [];
  let text = '';

  const flush = () => {
    if (text.length === 0) return;

    let segIndex = 0;
    for (const [start, end] of findFoldedMatches(text, needle)) {
      while (segIndex < segments.length && segments[segIndex].end <= start) segIndex++;
      const startSeg = segments[segIndex];
      let endSegIndex = segIndex;
      while (endSegIndex < segments.length && segments[endSegIndex].end < end) endSegIndex++;
      const endSeg = segments[endSegIndex];
      if (!startSeg || !endSeg) continue;

      const range = document.createRange();
      range.setStart(startSeg.node, startSeg.domStart + (start - startSeg.start));
      range.setEnd(endSeg.node, endSeg.domStart + (end - endSeg.start));
      ranges.push(range);
    }

    segments = [];
    text = '';
  };

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.nodeValue ?? '';
      if (!value) return;
      if (!value.includes('\uFEFF')) {
        const start = text.length;
        text += value;
        segments.push({ domStart: 0, end: text.length, node: node as Text, start });
        return;
      }

      let sliceStart = 0;
      while (sliceStart < value.length) {
        const bomIndex = value.indexOf('\uFEFF', sliceStart);
        const sliceEnd = bomIndex === -1 ? value.length : bomIndex;
        if (sliceEnd > sliceStart) {
          const slice = value.slice(sliceStart, sliceEnd);
          const start = text.length;
          text += slice;
          segments.push({ domStart: sliceStart, end: text.length, node: node as Text, start });
        }
        if (bomIndex === -1) break;
        sliceStart = bomIndex + 1;
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    if (isSkippedElement(element, includeEditable)) return;

    const isBlock = BLOCK_TAGS.has(element.tagName);
    if (isBlock) flush();
    for (let child = element.firstChild; child; child = child.nextSibling) {
      walk(child);
    }
    if (isBlock) flush();
  };

  for (let child = root.firstChild; child; child = child.nextSibling) {
    walk(child);
  }
  flush();

  return ranges;
};

/** Registers `ranges` under `name`, or drops the registry entry when there are none. */
export const setHighlightRanges = (name: string, ranges: Range[], priority: number) => {
  if (!supportsHighlightApi()) return;
  if (ranges.length === 0) {
    CSS.highlights.delete(name);
    return;
  }
  const highlight = new Highlight(...ranges);
  highlight.priority = priority;
  CSS.highlights.set(name, highlight);
};

export const clearHighlights = (names: string[]) => {
  if (!supportsHighlightApi()) return;
  for (const name of names) CSS.highlights.delete(name);
};

const SCROLL_MARGIN = 64;

export interface ScrollRangeIntoViewOptions {
  behavior?: ScrollBehavior;
}

/**
 * Centers `range` in `container` unless it is already comfortably on screen.
 * Text ranges have no `scrollIntoView`, and scrolling the range's parent
 * element would jump a whole long paragraph to the top instead of the match.
 */
export const scrollRangeIntoView = (
  range: Range,
  container: HTMLElement,
  { behavior = 'smooth' }: ScrollRangeIntoViewOptions = {},
) => {
  // jsdom ranges have no layout.
  if (typeof range.getBoundingClientRect !== 'function') return;
  const rect = range.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  if (rect.height === 0 && rect.width === 0) return;

  if (rect.top >= box.top + SCROLL_MARGIN && rect.bottom <= box.bottom - SCROLL_MARGIN) return;

  container.scrollTo({
    behavior,
    top: container.scrollTop + rect.top - box.top - box.height / 2 + rect.height / 2,
  });
};
