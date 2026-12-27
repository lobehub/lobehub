/**
 * Minimal forward-only HTML tag walker shared by the structure pre-scan and the plain-text
 * fallback. It never builds a tree and never backtracks, so it runs in time linear to the input
 * whatever the markup looks like.
 */

const isTagNameStart = (code: number) => (code >= 97 && code <= 122) || (code >= 65 && code <= 90); // a-z A-Z

const isTagNameChar = (code: number) =>
  isTagNameStart(code) || (code >= 48 && code <= 57) || code === 45 || code === 58; // 0-9 - :

export interface HtmlWalkHandlers {
  onEndTag?: (name: string) => void;
  /**
   * `name` is lower-cased; `end` is the index right after the tag's `>`. Return an index to
   * resume from (to skip an element's raw content), or nothing to continue after the tag.
   */
  onStartTag?: (name: string, selfClosed: boolean, end: number) => number | void;
  /** Text between tags, entities still encoded. A lone `<` that opens no tag stays in the text. */
  onText?: (text: string) => void;
}

export const walkHtml = (html: string, { onEndTag, onStartTag, onText }: HtmlWalkHandlers) => {
  const length = html.length;
  let i = 0;
  let textStart = 0;

  const flushText = (until: number) => {
    if (onText && until > textStart) onText(html.slice(textStart, until));
  };

  while (i < length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) break;
    i = lt + 1;

    if (html.startsWith('!--', i)) {
      flushText(lt);
      const end = html.indexOf('-->', i + 3);
      i = end === -1 ? length : end + 3;
      textStart = i;
      continue;
    }

    const isEnd = html.charCodeAt(i) === 47; // '/'
    const nameStart = isEnd ? i + 1 : i;

    if (!isTagNameStart(html.charCodeAt(nameStart))) {
      // `<!doctype>` / `<?xml ...>` are dropped; any other `<` is literal text.
      if (html.charCodeAt(i) === 33 || html.charCodeAt(i) === 63) {
        flushText(lt);
        const gt = html.indexOf('>', i);
        i = gt === -1 ? length : gt + 1;
        textStart = i;
      }
      continue;
    }

    let nameEnd = nameStart;
    while (nameEnd < length && isTagNameChar(html.charCodeAt(nameEnd))) nameEnd++;

    // End of the tag: the next `>` outside a quoted attribute value.
    let j = nameEnd;
    let quote = 0;
    while (j < length) {
      const code = html.charCodeAt(j);
      if (quote) {
        if (code === quote) quote = 0;
      } else if (code === 34 || code === 39) {
        quote = code;
      } else if (code === 62) {
        break;
      }
      j++;
    }

    flushText(lt);
    if (j >= length) {
      // An unterminated tag runs to the end of the input.
      textStart = length;
      break;
    }

    const name = html.slice(nameStart, nameEnd).toLowerCase();
    i = j + 1;

    if (isEnd) {
      onEndTag?.(name);
    } else {
      const resumeAt = onStartTag?.(name, html.charCodeAt(j - 1) === 47, i);
      if (typeof resumeAt === 'number') i = Math.max(i, Math.min(resumeAt, length));
    }
    textStart = i;
  }

  flushText(length);
};

/**
 * Index of the `</name` that closes a raw-text element (script, style, ...), case-insensitively,
 * searching from `from`; the input length when there is none.
 */
export const indexOfEndTag = (html: string, name: string, from: number): number => {
  let at = from;
  while (true) {
    const lt = html.indexOf('</', at);
    if (lt === -1) return html.length;
    if (html.slice(lt + 2, lt + 2 + name.length).toLowerCase() === name) return lt;
    at = lt + 2;
  }
};
