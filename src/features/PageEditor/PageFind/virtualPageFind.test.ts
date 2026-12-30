import { describe, expect, it } from 'vitest';

import { collectVirtualMatches, resolveNextVirtualIndex } from './virtualPageFind';

describe('collectVirtualMatches', () => {
  it('counts matches across offscreen blocks, folds case, strips U+FEFF, and tracks indexInBlock', () => {
    const blocks = [
      { id: 'b1', text: 'First Alpha and \uFEFFalpha\uFEFF here' },
      { id: 'b2', text: 'No hits in this block' },
      { id: 'b3', text: 'Line one alpha\nalpha line two' },
    ];

    expect(collectVirtualMatches(blocks, '  ALPHA ')).toEqual([
      { blockId: 'b1', indexInBlock: 0, offsetInBlock: 6 },
      { blockId: 'b1', indexInBlock: 1, offsetInBlock: 16 },
      { blockId: 'b3', indexInBlock: 0, offsetInBlock: 9 },
      { blockId: 'b3', indexInBlock: 1, offsetInBlock: 15 },
    ]);
  });

  it('never matches across newline line/cell separators inserted by FindIndex', () => {
    const blocks = [{ id: 'b1', text: '跨块\n测试' }];

    expect(collectVirtualMatches(blocks, '跨块测试')).toEqual([]);
    expect(collectVirtualMatches(blocks, '跨块')).toHaveLength(1);
    expect(collectVirtualMatches(blocks, '测试')).toHaveLength(1);
  });

  it('returns empty for blank or BOM-only queries', () => {
    const blocks = [{ id: 'b1', text: 'hello' }];

    expect(collectVirtualMatches(blocks, '  \uFEFF  ')).toEqual([]);
  });
});

describe('resolveNextVirtualIndex', () => {
  it('anchors to the nearest match inside the same block after edits', () => {
    const previous = { blockId: 'b2', indexInBlock: 0, offsetInBlock: 20 };
    const updated = [
      { blockId: 'b1', indexInBlock: 0, offsetInBlock: 0 },
      { blockId: 'b2', indexInBlock: 0, offsetInBlock: 5 },
      { blockId: 'b2', indexInBlock: 1, offsetInBlock: 24 },
    ];

    expect(resolveNextVirtualIndex(updated, previous, 0)).toBe(2);
  });

  it('clamps fallback index when the previous block has no matches left', () => {
    const previous = { blockId: 'removed', indexInBlock: 0, offsetInBlock: 10 };
    const updated = [
      { blockId: 'b1', indexInBlock: 0, offsetInBlock: 0 },
      { blockId: 'b2', indexInBlock: 0, offsetInBlock: 4 },
    ];

    expect(resolveNextVirtualIndex(updated, previous, 5)).toBe(1);
    expect(resolveNextVirtualIndex([], previous, 5)).toBe(0);
  });
});
