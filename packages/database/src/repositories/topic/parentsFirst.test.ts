import { describe, expect, it } from 'vitest';

import { parentsFirst } from './parentsFirst';

const ids = (rows: { id: string; parentId?: string | null }[]) =>
  parentsFirst(rows).map((row) => row.id);

describe('parentsFirst', () => {
  it('keeps the given order when parents already come first', () => {
    expect(ids([{ id: 'a' }, { id: 'b', parentId: 'a' }, { id: 'c', parentId: 'a' }])).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('places the whole missing chain before an early reply', () => {
    expect(
      ids([{ id: 'c', parentId: 'b' }, { id: 'x' }, { id: 'b', parentId: 'a' }, { id: 'a' }]),
    ).toEqual(['a', 'b', 'c', 'x']);
  });

  it('keeps a row whose parent is not in the list', () => {
    expect(
      ids([
        { id: 'a', parentId: 'elsewhere' },
        { id: 'b', parentId: null },
      ]),
    ).toEqual(['a', 'b']);
  });

  it('returns every row of a cycle once', () => {
    expect(
      ids([
        { id: 'a', parentId: 'b' },
        { id: 'b', parentId: 'a' },
      ]).sort(),
    ).toEqual(['a', 'b']);
  });
});
