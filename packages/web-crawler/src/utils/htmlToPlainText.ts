import { indexOfEndTag, walkHtml } from './htmlTokenizer';

/**
 * Linear-time plain-text extraction from raw HTML, without building a DOM.
 *
 * The degraded path for pages whose structure would make the DOM / Readability / markdown
 * pipeline run for seconds to minutes (see `htmlStructure.ts`): tags are dropped, script / style
 * contents skipped, block-level boundaries become line breaks and common entities are decoded.
 * Every character is visited a bounded number of times, so even 1 MB of pathological markup
 * finishes in milliseconds.
 */

/** Skipped together with their content. */
const SKIPPED_ELEMENTS = new Set(['noscript', 'script', 'style', 'template', 'svg', 'math']);

/**
 * Foreign (SVG / MathML) elements: `/>` closes them, so a self-closed one has no content to skip,
 * and one that is never closed is not skipped either, so the text after it is kept.
 */
const FOREIGN_ELEMENTS = new Set(['math', 'svg']);

/** Tags that start a new line in the extracted text. */
const BLOCK_ELEMENTS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'caption',
  'dd',
  'details',
  'dialog',
  'div',
  'dl',
  'dt',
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
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  apos: "'",
  copy: '©',
  gt: '>',
  hellip: '…',
  laquo: '«',
  ldquo: '“',
  lsquo: '‘',
  lt: '<',
  mdash: '—',
  nbsp: ' ',
  ndash: '–',
  quot: '"',
  raquo: '»',
  rdquo: '”',
  reg: '®',
  rsquo: '’',
  trade: '™',
};

const decodeEntities = (text: string) =>
  text.replaceAll(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1] === 'x' || entity[1] === 'X'
          ? Number.parseInt(entity.slice(2), 16)
          : Number.parseInt(entity.slice(1), 10);
      return code > 0 && code <= 0x10_ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });

const normalizeWhitespace = (text: string) =>
  text
    .split('\n')
    .map((line) => line.replaceAll(/[\t\f\v\r  ]+/g, ' ').trim())
    .join('\n')
    .replaceAll(/\n{3,}/g, '\n\n')
    .trim();

export interface PlainTextResult {
  content: string;
  title?: string;
}

export const htmlToPlainText = (html: string): PlainTextResult => {
  const parts: string[] = [];
  let title: string | undefined;

  walkHtml(html, {
    onEndTag: (name) => {
      if (BLOCK_ELEMENTS.has(name)) parts.push('\n');
    },
    onStartTag: (name, selfClosed, end) => {
      if (name === 'title') {
        const close = indexOfEndTag(html, name, end);
        title ??= normalizeWhitespace(decodeEntities(html.slice(end, close))).replaceAll('\n', ' ');
        return close;
      }
      if (FOREIGN_ELEMENTS.has(name)) {
        if (selfClosed) return;
        const close = indexOfEndTag(html, name, end);
        return close < html.length ? close : undefined;
      }
      if (SKIPPED_ELEMENTS.has(name)) return indexOfEndTag(html, name, end);
      if (BLOCK_ELEMENTS.has(name)) parts.push('\n');
    },
    onText: (text) => parts.push(text),
  });

  return {
    content: normalizeWhitespace(decodeEntities(parts.join(''))),
    ...(title ? { title } : {}),
  };
};
