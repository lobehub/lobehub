import { textWidth } from './boardLabelLayout';

export const DECISION_RADIUS = 24;
export const DECISION_LINE_HEIGHT = 1.25;
export const DECISION_PAD_X = 20;
const DECISION_PAD_Y = 8;
const MAX_FONT_SIZE = 36;
const MIN_FONT_SIZE = 16;

/** Glyphs run slightly wider than the estimate; without slack an exact fit wraps once more. */
const WIDTH_SLACK = 0.95;

/**
 * CJK breaks between any two characters, except before closing punctuation, which never starts a
 * line; other scripts only break at spaces.
 */
const WORDS = /(?:[\u0021-\u10FF\u1200-\u2E7F]+|\s+|.)[、。〉》」』】〕！），：；？]*/gu;

/** Lines the words take at this size, or Infinity when one word alone is wider than the room. */
const lineCount = (words: string[], fontSize: number, room: number) => {
  let lines = 1;
  let used = 0;
  for (const word of words) {
    const width = textWidth(word, fontSize);
    if (width > room) return Number.POSITIVE_INFINITY;
    if (used + width > room) {
      lines += 1;
      used = 0;
    }
    if (used || word.trim()) used += width;
  }
  return lines;
};

/** The largest text that wraps inside the node; past the smallest size it is clamped to `lines`. */
export const decisionLayout = (title: string, width: number, height: number) => {
  const words = title.trim().match(WORDS) ?? [];
  const room = Math.max(1, (width - DECISION_PAD_X * 2) * WIDTH_SLACK);
  const fits = (fontSize: number) =>
    Math.max(1, Math.floor((height - DECISION_PAD_Y * 2) / (fontSize * DECISION_LINE_HEIGHT)));
  let fontSize = MAX_FONT_SIZE;
  while (fontSize > MIN_FONT_SIZE && lineCount(words, fontSize, room) > fits(fontSize))
    fontSize -= 1;
  return { fontSize, lines: fits(fontSize) };
};
