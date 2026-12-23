import { indexOfEndTag, walkHtml } from './htmlTokenizer';

/**
 * Cheap, linear pre-scan of raw HTML that estimates how deep the tree happy-dom builds from it
 * will nest, and how many elements it will hold, without building it.
 *
 * Why: the DOM → Readability → markdown pipeline is superlinear. Readability over happy-dom grows
 * roughly with the cube of the nesting depth, and happy-dom nests every unclosed `<div>`,
 * `<span>`, `<font>`, ... inside the previous one, so a page of a few KB holding a thousand
 * unclosed tags keeps a thread busy for minutes. node-html-markdown is superlinear in depth too
 * (3,000 levels: ~11 s, 6,000: ~90 s), so skipping only Readability is not enough. Flat pages
 * cost roughly quadratically in their element count.
 *
 * Measured for the whole `htmlToMarkdown` pipeline (happy-dom 21, @mozilla/readability 0.6,
 * node-html-markdown 1.3, one core):
 *
 *   nested `<div>text` only      depth 100: 0.6 s, 200: 2.5 s, 300: 6 s, 400: 13 s
 *   nested, 10 `<p>` per level   depth 64: 1.4 s, 128: 6 s, 200: 16 s
 *   flat `<p>` / `<br>`          10k elements: 4–5 s, 20k: 10–14 s, 40k: 30–52 s
 *   flat `<div><span><a>`        10k elements: 14 s
 *
 * Real pages measured the same way (22 news, docs, forum, wiki and app pages, up to 1 MB) nest
 * 8–36 levels deep and hold 20–8,200 elements, parsing in 0.03–9 s. The one outlier, the
 * single-page WHATWG parsing spec (depth 75, 15,000 elements), takes 26 s. The limits below keep
 * ordinary pages on the full pipeline and send structures that would run for many seconds to
 * `htmlToPlainText` instead.
 *
 * The scan mirrors happy-dom's own tree-building rules, which only look at the direct parent:
 * void elements open no level, `/>` closes only SVG elements, `<script>` / `<style>` / comments
 * are skipped as raw text, an end tag closes back to its innermost match, and the start tags that
 * implicitly end their parent (`<p><div>`, `<li><li>`, `<td><td>`, `<a>` inside `<a>`, table
 * parts) do so here as well. It is an estimate: the parse still runs under a hard time limit in
 * a worker thread (see `parseHtmlToMarkdown`).
 */

/** Nesting depth above which the page is reduced to plain text (real pages: up to ~75). */
export const MAX_PARSE_DEPTH = 128;

/** Element count above which the page is reduced to plain text (real pages: up to ~8,200). */
export const MAX_PARSE_ELEMENTS = 10_000;

export interface HtmlStructure {
  elementCount: number;
  maxDepth: number;
}

/** Elements happy-dom never gives children (`noDescendants`). */
const VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

/** Elements whose content happy-dom reads as raw text up to their own end tag. */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

/** A start tag of the same name directly inside one of these closes it (`<li><li>`). */
const NO_FIRST_LEVEL_SELF = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'optgroup']);

const P_FORBIDDEN = [
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'dialog',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
];
const CELL_FORBIDDEN = ['td', 'th', 'tr', 'tbody', 'tfoot', 'thead'];

/** Parent → start tags that close it when they appear as its direct child (`<p><div>`). */
const FORBIDDEN_CHILDREN: Record<string, Set<string>> = {
  caption: new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'col', 'colgroup']),
  dd: new Set(['dt', 'dd']),
  dt: new Set(['dt', 'dd']),
  option: new Set(['option', 'optgroup']),
  p: new Set(P_FORBIDDEN),
  rp: new Set(['rp', 'rt']),
  rt: new Set(['rp', 'rt']),
  td: new Set(CELL_FORBIDDEN),
  th: new Set(CELL_FORBIDDEN),
};

const SECTION_MOVE_EXCLUDE = new Set(['caption', 'colgroup', 'thead', 'tfoot', 'tbody']);

/**
 * Table parts that only accept the listed children. Anything else is moved out in front of the
 * table (it opens no level here) unless excluded, in which case the parent is closed instead.
 */
const TABLE_CONTENT: Record<string, { exclude?: Set<string>; permitted: Set<string> }> = {
  colgroup: { permitted: new Set(['col']) },
  table: {
    exclude: new Set(),
    permitted: new Set(['caption', 'colgroup', 'thead', 'tfoot', 'tbody']),
  },
  tbody: { exclude: SECTION_MOVE_EXCLUDE, permitted: new Set(['tr']) },
  tfoot: { exclude: SECTION_MOVE_EXCLUDE, permitted: new Set(['tr']) },
  thead: { exclude: SECTION_MOVE_EXCLUDE, permitted: new Set(['tr']) },
  tr: {
    exclude: new Set([...SECTION_MOVE_EXCLUDE, 'tr']),
    permitted: new Set(['td', 'th']),
  },
};

/** Elements that are dropped when their parent is not one of these. */
const PERMITTED_PARENTS: Record<string, Set<string>> = {
  caption: new Set(['table']),
  col: new Set(['colgroup']),
  tbody: new Set(['table']),
  td: new Set(['tr']),
  tfoot: new Set(['table']),
  th: new Set(['tr']),
  thead: new Set(['table']),
  tr: new Set(['tbody', 'tfoot', 'thead']),
};

/**
 * Linear scan: every character is read a bounded number of times, every element is pushed and
 * popped at most once. Follows happy-dom's own tree-building rules (`HTMLParser` with
 * `HTMLElementConfig`), which differ from the HTML spec: they only look at the direct parent.
 */
export const scanHtmlStructure = (html: string): HtmlStructure => {
  const stack: string[] = [];
  const openCount = new Map<string, number>();
  let elementCount = 0;
  let maxDepth = 0;

  const push = (name: string) => {
    stack.push(name);
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
    if (stack.length > maxDepth) maxDepth = stack.length;
  };

  const pop = () => {
    const top = stack.pop()!;
    openCount.set(top, openCount.get(top)! - 1);
    return top;
  };

  /** Pops up to and including the innermost open `name`; no-op when none is open. */
  const closeTo = (name: string) => {
    if (!openCount.get(name)) return;
    while (stack.length > 0 && pop() !== name);
  };

  /**
   * Applies the implicit closes a start tag causes; returns false when happy-dom does not open
   * the element where it stands (moved in front of a table, or dropped).
   */
  const placeStartTag = (name: string): boolean => {
    while (stack.length > 0) {
      const parent = stack.at(-1)!;
      const table = TABLE_CONTENT[parent];
      if (table && !table.permitted.has(name)) {
        // `<table><tr>` gets an implied `<tbody>`.
        if (name === 'tr' && parent === 'table') {
          push('tbody');
          continue;
        }
        if (table.exclude && !table.exclude.has(name)) return false;
        pop();
        continue;
      }
      if (NO_FIRST_LEVEL_SELF.has(name) && parent === name) {
        pop();
        continue;
      }
      if (FORBIDDEN_CHILDREN[parent]?.has(name)) {
        pop();
        continue;
      }
      if (name === 'a' && openCount.get('a')) {
        closeTo('a');
        continue;
      }
      break;
    }
    const parents = PERMITTED_PARENTS[name];
    return !parents || parents.has(stack.at(-1) ?? '');
  };

  walkHtml(html, {
    onEndTag: closeTo,
    onStartTag: (name, selfClosed, end) => {
      elementCount++;

      if (RAW_TEXT_ELEMENTS.has(name)) return indexOfEndTag(html, name, end);
      if (!placeStartTag(name)) return;
      if (VOID_ELEMENTS.has(name)) return;
      // `/>` only closes an element in the SVG namespace; on an HTML element it is ignored.
      if (selfClosed && (name === 'svg' || openCount.get('svg'))) return;

      push(name);
    },
  });

  return { elementCount, maxDepth };
};

/** Whether the full DOM / Readability / markdown pipeline risks a multi-second (or far longer) run. */
export const exceedsParseBudget = ({ elementCount, maxDepth }: HtmlStructure) =>
  maxDepth > MAX_PARSE_DEPTH || elementCount > MAX_PARSE_ELEMENTS;
