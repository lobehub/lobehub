import { describe, expect, it } from 'vitest';

import { cursorPlacement, pictureWidth } from './remoteCursor';

describe('pictureWidth', () => {
  it('follows the side that limits a picture drawn with object-fit: contain', () => {
    expect(pictureWidth({ height: 600, width: 1600 }, { height: 1080, width: 1920 })).toBeCloseTo(
      1066.67,
    );
    expect(pictureWidth({ height: 900, width: 800 }, { height: 1080, width: 1920 })).toBe(800);
  });
});

describe('cursorPlacement', () => {
  const arrow = { height: 22, hotX: 12, hotY: 11, sourceWidth: 1512, width: 23 };

  it('draws the cursor at the size it has on the streamed screen as shown here', () => {
    expect(cursorPlacement(arrow, 756)).toEqual({ height: 11, hotX: 6, hotY: 6, width: 12 });
    expect(cursorPlacement(arrow, 1512)).toEqual({ height: 22, hotX: 12, hotY: 11, width: 23 });
  });

  it('stays within the size browsers accept for a cursor image', () => {
    const placement = cursorPlacement(
      { ...arrow, height: 128, hotX: 64, hotY: 64, width: 128 },
      3024,
    );
    expect(placement.width).toBeLessThanOrEqual(128);
    expect(placement.height).toBeLessThanOrEqual(128);
    expect(placement.hotX).toBeLessThan(placement.width);
  });
});
