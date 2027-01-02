import { describe, expect, it } from 'vitest';

import { columnStep, countHiddenColumns } from './columnScroll';

/** Columns of `width` with `gap` between them, scrolled by `scrolled`. */
const columnsOf = (count: number, width: number, gap = 33, scrolled = 0) =>
  Array.from({ length: count }, (_, index) => {
    const left = 16 + index * (width + gap) - scrolled;
    return { left, right: left + width };
  });

describe('countHiddenColumns', () => {
  it('counts the third member that starts outside of a 928px bubble', () => {
    const viewport = { left: 0, right: 928 };
    expect(countHiddenColumns(viewport, columnsOf(3, 431))).toEqual({ after: 1, before: 0 });
    // Scrolled to the end: the first member is the one out of view.
    expect(countHiddenColumns(viewport, columnsOf(3, 431, 33, 463))).toEqual({
      after: 0,
      before: 1,
    });
  });

  it('counts every member after the first on a phone, although the next one peeks in', () => {
    const viewport = { left: 0, right: 358 };
    expect(countHiddenColumns(viewport, columnsOf(3, 286))).toEqual({ after: 2, before: 0 });
    expect(countHiddenColumns(viewport, columnsOf(3, 286, 33, 319))).toEqual({
      after: 1,
      before: 1,
    });
  });

  it('counts nobody when all members fit', () => {
    expect(countHiddenColumns({ left: 0, right: 928 }, columnsOf(2, 431))).toEqual({
      after: 0,
      before: 0,
    });
  });
});

describe('columnStep', () => {
  it('moves by one member', () => {
    expect(columnStep({ left: 0, right: 358 }, columnsOf(3, 286))).toBe(319);
    expect(columnStep({ left: 0, right: 358 }, columnsOf(1, 286))).toBe(358);
  });
});
