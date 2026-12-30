import { describe, expect, it } from 'vitest';

import { boardRadius } from './boardRadius';

describe('boardRadius', () => {
  const desktop = { h: 900, w: 1440 };

  it('stays the same size on screen while zooming', () => {
    expect(boardRadius(desktop, 1)).toBe(8);
    expect(boardRadius(desktop, 0.25) * 0.25).toBe(8);
    expect(boardRadius(desktop, 2) * 2).toBe(8);
  });

  it('is capped by the short side when the board is small on screen', () => {
    expect(boardRadius(desktop, 0.05)).toBeCloseTo(54);
    expect(boardRadius({ h: 844, w: 390 }, 0.05)).toBeCloseTo(23.4);
  });
});
