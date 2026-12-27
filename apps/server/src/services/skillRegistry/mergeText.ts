import { diffArrays } from 'diff';

/** Lines `[start, end)` of the base text replaced by `lines`. */
interface Hunk {
  end: number;
  lines: string[];
  start: number;
}

const diffHunks = (base: string[], next: string[]): Hunk[] => {
  const hunks: Hunk[] = [];
  let position = 0;
  let open: Hunk | undefined;
  for (const { added, removed, value } of diffArrays(base, next)) {
    if (!added && !removed) {
      position += value.length;
      open = undefined;
      continue;
    }
    if (!open) {
      open = { end: position, lines: [], start: position };
      hunks.push(open);
    }
    if (added) open.lines.push(...value);
    else {
      position += value.length;
      open.end = position;
    }
  }
  return hunks;
};

const isInsertion = (hunk: Hunk) => hunk.start === hunk.end;
const isSameHunk = (a: Hunk, b: Hunk) =>
  a.start === b.start &&
  a.end === b.end &&
  a.lines.length === b.lines.length &&
  a.lines.every((line, index) => line === b.lines[index]);

/**
 * Applies the change from `base` to `mine` on top of `latest`, which was
 * written from the same `base`, line by line. Undefined when both changed the
 * same or neighbouring lines, so no edit is ever dropped or guessed at.
 *
 * With `keepBothInsertions`, lines both sides inserted at one spot are kept
 * one after the other, the published ones first: that is two runs each
 * appending an entry to a log. Only for prose — in code the two may not work
 * together.
 */
export const mergeText = (
  base: string,
  mine: string,
  latest: string,
  { keepBothInsertions = false }: { keepBothInsertions?: boolean } = {},
): string | undefined => {
  if (mine === latest) return latest;

  const baseLines = base.split('\n');
  const mineHunks = diffHunks(baseLines, mine.split('\n'));
  const latestHunks = diffHunks(baseLines, latest.split('\n'));

  const merged: string[] = [];
  let position = 0;
  const apply = ({ end, lines, start }: Hunk) => {
    merged.push(...baseLines.slice(position, start), ...lines);
    position = end;
  };

  while (mineHunks.length > 0 || latestHunks.length > 0) {
    const [ours] = mineHunks;
    const [theirs] = latestHunks;
    if (!ours || (theirs && theirs.end < ours.start)) {
      apply(latestHunks.shift()!);
    } else if (!theirs || ours.end < theirs.start) {
      apply(mineHunks.shift()!);
    } else if (isSameHunk(ours, theirs)) {
      apply(latestHunks.shift()!);
      mineHunks.shift();
    } else if (
      keepBothInsertions &&
      isInsertion(ours) &&
      isInsertion(theirs) &&
      ours.start === theirs.start
    ) {
      apply(latestHunks.shift()!);
      apply(mineHunks.shift()!);
    } else {
      return undefined;
    }
  }

  merged.push(...baseLines.slice(position));
  return merged.join('\n');
};
