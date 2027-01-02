import { diffWords } from 'diff';

export interface TextDiffPart {
  text: string;
  type: 'added' | 'removed' | 'same';
}

/** Unchanged text kept on each side of a change: the rest of its line, if that is not long. */
const CONTEXT = 40;
/** Two texts with less in common than this read better one after the other. */
const MIN_COMMON = 0.35;

/** The end of the line a change sits in. */
const headOf = (text: string): string => {
  const end = text.indexOf('\n');
  const line = end < 0 ? text : text.slice(0, end);
  return line.length > CONTEXT ? `${line.slice(0, CONTEXT)}…` : line;
};

/** The start of the line a change sits in. */
const tailOf = (text: string): string => {
  const line = text.slice(text.lastIndexOf('\n') + 1);
  return line.length > CONTEXT ? `…${line.slice(-CONTEXT)}` : line;
};

const shorten = (text: string, isFirst: boolean, isLast: boolean): string => {
  const head = isFirst ? '' : headOf(text);
  const tail = isLast ? '' : tailOf(text);
  if (head.length + tail.length >= text.length) return text;
  if (isFirst) return tail;
  if (isLast) return head;
  return text.includes('\n') ? `${head}\n${tail}` : `${head} ${tail}`;
};

/**
 * What changed inside a text, with the unchanged parts cut short. `undefined`
 * when it was rewritten and there is nothing to compare.
 */
export const diffText = (before: string, after: string): TextDiffPart[] | undefined => {
  const segmenter =
    typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new Intl.Segmenter(undefined, { granularity: 'word' })
      : undefined;
  const changes = diffWords(before, after, segmenter ? { intlSegmenter: segmenter } : undefined);
  const common = changes
    .filter((change) => !change.added && !change.removed)
    .reduce((sum, change) => sum + change.value.length, 0);
  if (common < Math.max(before.length, after.length) * MIN_COMMON) return undefined;

  return changes.map((change, index) =>
    change.added
      ? { text: change.value, type: 'added' }
      : change.removed
        ? { text: change.value, type: 'removed' }
        : {
            text: shorten(change.value, index === 0, index === changes.length - 1),
            type: 'same',
          },
  );
};

/** A list on one line, for places with room for one. */
export const toOneLine = (text: string): string =>
  text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[*+-]|\d+[).、]|#{1,6})\s+/, '').trim())
    .filter(Boolean)
    .join(' · ');
