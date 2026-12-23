import { describe, expect, it } from 'vitest';

import { applyTextSnapshot, isSequencedSnapshot, spliceHasGap } from './textSnapshot';

describe('textSnapshot', () => {
  it('replace swaps the whole text', () => {
    expect(applyTextSnapshot('old', { content: 'new text', mode: 'replace' })).toBe('new text');
  });

  it('splice keeps the text before the offset and replaces the rest', () => {
    expect(applyTextSnapshot('Hello ', { content: 'world', mode: 'splice', offset: 6 })).toBe(
      'Hello world',
    );
    // Applying it again, on the result, is a no-op: this is what makes a
    // redelivered snapshot safe.
    expect(applyTextSnapshot('Hello world', { content: 'world', mode: 'splice', offset: 6 })).toBe(
      'Hello world',
    );
  });

  it('splice beyond the end appends instead of padding', () => {
    expect(spliceHasGap('abc', 5)).toBe(true);
    expect(applyTextSnapshot('abc', { content: 'x', mode: 'splice', offset: 5 })).toBe('abcx');
  });

  it('only recognizes a splice that has a seq and a non-negative integer offset', () => {
    expect(isSequencedSnapshot({ snapshotMode: 'replace', snapshotSeq: 1 })).toBe(true);
    expect(isSequencedSnapshot({ snapshotMode: 'replace' })).toBe(false);
    expect(isSequencedSnapshot({ snapshotMode: 'splice', snapshotOffset: 0, snapshotSeq: 1 })).toBe(
      true,
    );
    expect(isSequencedSnapshot({ snapshotMode: 'splice', snapshotSeq: 1 })).toBe(false);
    expect(
      isSequencedSnapshot({ snapshotMode: 'splice', snapshotOffset: -1, snapshotSeq: 1 }),
    ).toBe(false);
    expect(
      isSequencedSnapshot({ snapshotMode: 'splice', snapshotOffset: 1.5, snapshotSeq: 1 }),
    ).toBe(false);
  });
});
