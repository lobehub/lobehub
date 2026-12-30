import { describe, expect, it, vi } from 'vitest';

import { createSnapshotApplier } from './streamedSnapshot';

const replace = (content: string, snapshotSeq: number) => ({
  content,
  snapshotMode: 'replace' as const,
  snapshotSeq,
});
const splice = (content: string, snapshotOffset: number, snapshotSeq: number) => ({
  content,
  snapshotMode: 'splice' as const,
  snapshotOffset,
  snapshotSeq,
});

const setup = (rows: string[]) => {
  // Each refetch reveals the next stored row; the last one repeats.
  let current = rows[0] ?? '';
  let refetchCount = 0;
  const refetch = vi.fn(async () => {
    refetchCount += 1;
    current = rows[Math.min(refetchCount, rows.length - 1)];
  });
  const applier = createSnapshotApplier(() => ({
    messageId: 'msg',
    readStored: () => ({ content: current }),
    refetch,
  }));
  return { applier, refetch };
};

describe('createSnapshotApplier splice with a gap', () => {
  it('uses the refetched row when the store row was shorter than the offset', async () => {
    const { applier, refetch } = setup(['Hel', 'Hello ']);

    const next = await applier.apply(splice('world', 6, 5), 'content', '');

    expect(refetch).toHaveBeenCalledTimes(1);
    expect(next).toBe('Hello world');
  });

  it('skips the refetch when the store row already covers the offset', async () => {
    const { applier, refetch } = setup(['Hello ']);

    expect(await applier.apply(splice('world', 6, 5), 'content', '')).toBe('Hello world');
    expect(refetch).not.toHaveBeenCalled();
  });

  it('drops the splice when the refetch is still short, and the next replace corrects it', async () => {
    const { applier, refetch } = setup(['Hel']);

    const dropped = await applier.apply(splice('world', 6, 5), 'content', '');

    expect(refetch).toHaveBeenCalledTimes(1);
    // No hole such as "world" or "Helworld" is displayed.
    expect(dropped).toBeUndefined();

    const corrected = await applier.apply(replace('Hello world!', 6), 'content', '');
    expect(corrected).toBe('Hello world!');
  });

  it('returns undefined for a redelivered seq without reading or refetching', async () => {
    const { applier, refetch } = setup(['Hello ']);

    expect(await applier.apply(splice('world', 6, 5), 'content', '')).toBe('Hello world');
    refetch.mockClear();

    expect(applier.apply(splice('world', 6, 5), 'content', 'Hello world')).toBeUndefined();
    expect(applier.apply(splice('wor', 6, 4), 'content', 'Hello world')).toBeUndefined();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('tracks reasoning seqs separately from content', async () => {
    const { applier } = setup(['']);

    expect(await applier.apply(replace('a', 3), 'content', '')).toBe('a');
    expect(
      await applier.apply(
        { reasoning: 'r', snapshotMode: 'replace', snapshotSeq: 3 },
        'reasoning',
        '',
      ),
    ).toBe('r');
  });

  it('lets a redelivered seq apply once the row catches up after a dropped splice', async () => {
    const { applier } = setup(['ab', 'ab', 'abcdef']);
    expect(await applier.apply(splice('X', 6, 1), 'content', 'ab')).toBeUndefined();
    expect(await applier.apply(splice('X', 6, 1), 'content', 'ab')).toBe('abcdefX');
  });

  it('keeps ignoring a redelivered seq that was applied', async () => {
    const { applier } = setup(['']);
    expect(await applier.apply(replace('hi', 1), 'content', '')).toBe('hi');
    expect(applier.apply(replace('hi', 1), 'content', 'hi')).toBeUndefined();
  });
});
