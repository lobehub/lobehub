/** Custom HAST / React element tag rendered for `[[term]]` wikilinks. */
export const GLOSSARY_LINK_TAG = 'glossary-term';

export interface GlossaryLinkToken {
  /** Optional custom display label from `[[term|display]]`. */
  display?: string;
  /** Raw term name to resolve against the glossary/entity index. */
  term: string;
}

const MAX_TERM_LENGTH = 120;
const NUMERIC_ONLY_RE = /^\d+$/;
const GLOSSARY_LINK_RE = /\[\[([^\n[\]]{1,160})\]\]/g;

/** Parse the inner content of `[[...]]` into a normalized token, or null if invalid. */
export const parseGlossaryLinkInner = (inner: string): GlossaryLinkToken | null => {
  const pipeIndex = inner.indexOf('|');
  if (pipeIndex === -1) {
    const term = inner.trim();
    if (!term || term.length > MAX_TERM_LENGTH || NUMERIC_ONLY_RE.test(term)) return null;
    return { term };
  }

  const term = inner.slice(0, pipeIndex).trim();
  const display = inner.slice(pipeIndex + 1).trim();
  if (!term || term.length > MAX_TERM_LENGTH || NUMERIC_ONLY_RE.test(term)) return null;
  return display ? { display, term } : { term };
};

/**
 * Split plain text into literal string segments and `[[term]]` / `[[term|display]]` tokens.
 * Invalid or empty brackets stay as untouched literal text.
 */
export const splitGlossaryTerms = (text: string): Array<string | GlossaryLinkToken> => {
  if (!text.includes('[[')) return [text];

  const parts: Array<string | GlossaryLinkToken> = [];
  let lastIndex = 0;

  for (const match of text.matchAll(GLOSSARY_LINK_RE)) {
    const full = match[0];
    const inner = match[1];
    const start = match.index ?? 0;
    const token = parseGlossaryLinkInner(inner);
    if (!token) continue;

    if (start > lastIndex) {
      parts.push(text.slice(lastIndex, start));
    }
    parts.push(token);
    lastIndex = start + full.length;
  }

  if (lastIndex === 0) return [text];
  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
};

/** Extract unique term names referenced with `[[term]]` in a plain text or markdown string. */
export const extractGlossaryTerms = (text: string): string[] => {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of splitGlossaryTerms(text)) {
    if (typeof part === 'string') continue;
    const key = part.term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(part.term);
  }
  return terms;
};
