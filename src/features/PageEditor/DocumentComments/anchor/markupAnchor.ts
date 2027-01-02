import type { DocumentCommentSelectionAnchor } from '@lobechat/types';

import type { AnchorMatch, FlattenedText } from './textAnchor';

/** Past this many occurrences the quote is too short to tell them apart. */
const MAX_CANDIDATES = 2000;

/** What Markdown source spells out and its rendered text does not show. */
const MARKUP = new RegExp(
  [
    // A code fence with its language.
    /^[ \t]*(?:`{3,}|~{3,})[^\n]*$/,
    // The number of a list item, which the browser draws.
    /^[ \t]*(?:>[ \t]*)*\d+[.)](?=[ \t])/,
    // An image, and where a link leads.
    /!\[[^\]\n]*\]\([^)\n]*\)/,
    /\]\([^)\n]*\)/,
    // An MDX component's tag.
    /<\/?[A-Z][\w.]*(?:\s[^<>]*)?>/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'gm',
);
const WORDS = /[\p{L}\p{M}\p{N}]+/gu;

interface PlainText {
  /** Where each character of `text` sits in the original. */
  offsets: number[];
  text: string;
}

/** Letters and digits only: the part that source and rendered text have in common. */
const readPlainText = (original: string): PlainText => {
  const visible = original.replaceAll(MARKUP, (markup) => ' '.repeat(markup.length));
  const offsets: number[] = [];
  let text = '';
  for (const { 0: word, index } of visible.matchAll(WORDS)) {
    text += word;
    for (let offset = 0; offset < word.length; offset++) offsets.push(index + offset);
  }
  return { offsets, text };
};

const bodies = new WeakMap<FlattenedText, PlainText>();

const readBody = (flat: FlattenedText): PlainText => {
  const known = bodies.get(flat);
  if (known) return known;
  const body = readPlainText(flat.text);
  bodies.set(flat, body);
  return body;
};

/**
 * Find a quote taken from the other form of the same Markdown: from the source while its text is
 * on screen, or the reverse.
 *
 * Returns `null` when the text around the quote cannot single out one place.
 */
export const locateAnchorAcrossMarkup = (
  flat: FlattenedText,
  { prefix = '', quote, suffix = '' }: DocumentCommentSelectionAnchor,
): AnchorMatch | null => {
  // Read together, so that markup cut by the edge of the quote is still recognised.
  const source = readPlainText(prefix + quote + suffix);
  const quoteEnd = prefix.length + quote.length;
  const from = source.offsets.filter((offset) => offset < prefix.length).length;
  const to = source.offsets.filter((offset) => offset < quoteEnd).length;
  const needle = source.text.slice(from, to);
  if (!needle) return null;

  const { offsets, text } = readBody(flat);
  const contextScore = (index: number) => {
    let before = 0;
    while (
      before < Math.min(from, index) &&
      source.text[from - 1 - before] === text[index - 1 - before]
    )
      before++;
    let after = 0;
    const end = index + needle.length;
    while (
      to + after < source.text.length &&
      end + after < text.length &&
      source.text[to + after] === text[end + after]
    )
      after++;
    return before + after;
  };

  let best = -1;
  let bestScore = -1;
  let tied = false;
  let seen = 0;
  for (let index = text.indexOf(needle); index !== -1; index = text.indexOf(needle, index + 1)) {
    if (++seen > MAX_CANDIDATES) return null;
    const score = contextScore(index);
    tied = score === bestScore || (tied && score < bestScore);
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  }
  // The stored offset counts characters of the other form, so it cannot settle a tie.
  if (best === -1 || tied) return null;

  return { end: offsets[best + needle.length - 1] + 1, start: offsets[best] };
};
