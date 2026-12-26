import { describe, expect, it } from 'vitest';

import { dropTagPlacement } from '../dropTagPlacement';

const stage = { height: 800, width: 1200 };

describe('dropTagPlacement', () => {
  it('puts the tag above a window with room for it below the hint', () => {
    expect(
      dropTagPlacement({ box: { height: 300, left: 100, top: 200, width: 400 }, stage }),
    ).toEqual({ left: 108, top: 168 });
  });

  it('puts the tag inside a window near the top, clear of the hint', () => {
    expect(
      dropTagPlacement({ box: { height: 600, left: 300, top: 60, width: 800 }, stage }),
    ).toEqual({ left: 308, top: 68 });
  });

  it('ends the tag at the right edge of a window on the right half', () => {
    expect(
      dropTagPlacement({ box: { height: 300, left: 900, top: 200, width: 280 }, stage }),
    ).toEqual({ right: 28, top: 168 });
  });

  it('keeps the tag beside the pointer on the left half', () => {
    expect(dropTagPlacement({ pointer: { x: 200, y: 300 }, stage })).toEqual({
      left: 216,
      top: 316,
    });
  });

  it('flips the tag to the inside of the picture near its right and bottom edges', () => {
    expect(dropTagPlacement({ pointer: { x: 1150, y: 780 }, stage })).toEqual({
      bottom: 36,
      right: 66,
    });
  });

  it('has no place without a window or a pointer', () => {
    expect(dropTagPlacement({ stage })).toBeUndefined();
  });
});
