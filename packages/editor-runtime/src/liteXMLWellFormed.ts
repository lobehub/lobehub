const MARKUP_TAG_PATTERN = /<(\/?)([a-z][\w.:-]*)(?:\s[^<>]*|\/)?>/gi;

// `<` followed by a letter or `/` opens a tag for the XML parser, in any script
// (`<中文>`); a raw `<` before a digit, space or another `<` is accepted as text.
const TAG_START_PATTERN = /<\/?[\p{L}_]/gu;
const COMPLETE_TAG_PATTERN = /<\/?[a-z][\w.:-]*(?:\s[^<>]*|\/)?>/iy;

const describeMalformedMarkup = (litexml: string): string | undefined => {
  for (const { index } of litexml.matchAll(TAG_START_PATTERN)) {
    COMPLETE_TAG_PATTERN.lastIndex = index;
    if (!COMPLETE_TAG_PATTERN.test(litexml)) {
      const fragment = litexml
        .slice(index)
        .match(/^<[^<]{0,24}/)![0]
        .trimEnd();
      return `"${fragment}" starts a tag that is never closed with ">"`;
    }
  }

  const open: string[] = [];

  for (const [tag, closing, name] of litexml.matchAll(MARKUP_TAG_PATTERN)) {
    if (tag.endsWith('/>')) continue;
    if (!closing) {
      open.push(name);
      continue;
    }

    const at = open.lastIndexOf(name);
    if (at === -1) return `</${name}> has no matching opening tag`;
    if (at !== open.length - 1) return `<${open.at(-1)}> is never closed`;
    open.pop();
  }

  return open.length > 0 ? `<${open.at(-1)}> is never closed` : undefined;
};

/**
 * The editor parses LiteXML as XML and silently drops an operation whose
 * fragment is not well-formed — most often text that contains a raw `<`, such
 * as `-m <model>` or `List<string>`. Explain that instead of reporting a
 * rejection the caller cannot act on.
 */
export const findMalformedLiteXML = (litexml: string | string[]): string | undefined => {
  for (const fragment of Array.isArray(litexml) ? litexml : [litexml]) {
    const problem = describeMalformedMarkup(fragment);
    if (problem) {
      return `litexml is not well-formed XML (${problem}). Text cannot contain a raw "<": write a literal "<" as "&lt;" and "&" as "&amp;" (e.g. "&lt;model&gt;")`;
    }
  }
};

/** Tags the editor reads, see the `registerXMLReader` calls of @lobehub/editor. */
const EDITOR_TAGS =
  'a alert b chart code codeInline collapsible def emphasis file footnote footnote-section h1 h2 h3 h4 h5 h6 hr i img ins li link-card link-iframe math mathBlock mention ol p quote root schema-link span strong table td th tr u ul video';
/** HTML that models write as markup. A missing end tag is a mistake there, not text. */
const HTML_TAGS =
  'blockquote body br caption col colgroup del details div em figure h1 head html kbd mark pre s section small strike sub summary sup tbody tfoot thead tt';
const MARKUP_TAGS = new Set(`${EDITOR_TAGS} ${HTML_TAGS}`.toLowerCase().split(' '));
const VOID_TAGS = new Set(['col', 'hr', 'img']);
/** The editor writes a line break as a newline in the text and drops a `<br/>` without a word. */
const LINE_BREAK_PATTERN = /<br\s*\/?>/gi;

/**
 * Turns `<br>` into the newline the editor keeps, escapes the raw `<` of text such as
 * `level <DEBUG>` or `Map<string, number>`, and closes the `<hr>` HTML leaves open. Apart from
 * line breaks, only a fragment that is malformed now and well-formed afterwards is changed: what
 * the editor already accepts is not touched, and a real mistake in the markup is still reported
 * against what the caller sent.
 */
export const repairLiteXML = (source: string): string => {
  const litexml = source.replaceAll(LINE_BREAK_PATTERN, '\n');
  if (!describeMalformedMarkup(litexml)) return litexml;

  let repaired = '';
  let cursor = 0;
  for (const { index } of litexml.matchAll(TAG_START_PATTERN)) {
    COMPLETE_TAG_PATTERN.lastIndex = index;
    const tag = COMPLETE_TAG_PATTERN.exec(litexml)?.[0];
    const name = tag?.match(/[a-z][\w.:-]*/i)?.[0].toLowerCase();

    if (!tag || !name || !MARKUP_TAGS.has(name)) {
      repaired += `${litexml.slice(cursor, index)}&lt;`;
      cursor = index + 1;
    } else if (VOID_TAGS.has(name) && !tag.startsWith('</') && !tag.endsWith('/>')) {
      repaired += `${litexml.slice(cursor, index)}${tag.slice(0, -1)}/>`;
      cursor = index + tag.length;
    }
  }
  repaired += litexml.slice(cursor);

  return describeMalformedMarkup(repaired) ? source : repaired;
};
