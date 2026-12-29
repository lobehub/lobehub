import type { FindBlock } from '@lobehub/editor';

import { findFoldedMatches } from '@/utils/findInDom';

export interface VirtualFindMatch {
  blockId: string;
  /** Zero-based match position within `blockId` across all lines of that block. */
  indexInBlock: number;
  /** Character offset inside `block.text` used to preserve the active match across edits. */
  offsetInBlock: number;
}

/**
 * Collect matches across every block in a virtualized document's Lexical state.
 * Splits each block on `\n` (the separator `FindIndex` inserts at line/cell
 * boundaries) and strips Lexical's `U+FEFF` sentinels so counts match rendered
 * DOM finds without ever concatenating separate lines.
 */
export const collectVirtualMatches = (
  blocks: readonly Pick<FindBlock, 'id' | 'text'>[],
  keyword: string,
): VirtualFindMatch[] => {
  const needle = keyword.replaceAll('\uFEFF', '').trim().toLowerCase();
  if (!needle) return [];

  const matches: VirtualFindMatch[] = [];
  for (const block of blocks) {
    let indexInBlock = 0;
    let lineStart = 0;
    const text = block.text;

    while (lineStart <= text.length) {
      const newlineIndex = text.indexOf('\n', lineStart);
      const lineEnd = newlineIndex === -1 ? text.length : newlineIndex;
      const line = text.slice(lineStart, lineEnd);
      const cleanLine = line.includes('\uFEFF') ? line.replaceAll('\uFEFF', '') : line;

      if (cleanLine) {
        for (const [start] of findFoldedMatches(cleanLine, needle)) {
          matches.push({
            blockId: block.id,
            indexInBlock: indexInBlock++,
            offsetInBlock: lineStart + start,
          });
        }
      }

      if (newlineIndex === -1) break;
      lineStart = newlineIndex + 1;
    }
  }

  return matches;
};

/**
 * Keep the active match anchored to the nearest hit inside the same block after
 * an edit, or clamp `fallbackIndex` when that block no longer has a match.
 */
export const resolveNextVirtualIndex = (
  matches: readonly VirtualFindMatch[],
  previous: VirtualFindMatch | undefined,
  fallbackIndex: number,
): number => {
  if (matches.length === 0) return 0;

  if (previous) {
    let bestIndex = -1;
    let bestDistance = Infinity;
    for (const [index, match] of matches.entries()) {
      if (match.blockId !== previous.blockId) continue;
      const distance = Math.abs(match.offsetInBlock - previous.offsetInBlock);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    }
    if (bestIndex !== -1) return bestIndex;
  }

  return Math.min(Math.max(fallbackIndex, 0), matches.length - 1);
};
