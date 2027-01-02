import { describe, expect, it } from 'vitest';

import { pointerAngle, stopAtAngle, stopFraction } from './dial';

describe('pointerAngle', () => {
  it('measures clockwise from straight up in screen coordinates', () => {
    expect(pointerAngle(0, -10)).toBeCloseTo(0);
    expect(pointerAngle(10, 0)).toBeCloseTo(90);
    expect(pointerAngle(-10, 0)).toBeCloseTo(-90);
    expect(Math.abs(pointerAngle(0, 10))).toBeCloseTo(180);
  });
});

describe('stopAtAngle', () => {
  it('snaps to the nearest of evenly spread stops', () => {
    // 5 stops at -135, -67.5, 0, 67.5, 135.
    expect(stopAtAngle(-135, 5)).toBe(0);
    expect(stopAtAngle(-40, 5)).toBe(1);
    expect(stopAtAngle(10, 5)).toBe(2);
    expect(stopAtAngle(100, 5)).toBe(3);
  });

  it('clamps angles in the bottom gap to the nearer end', () => {
    expect(stopAtAngle(-170, 5)).toBe(0);
    expect(stopAtAngle(170, 5)).toBe(4);
  });

  it('has a single stop when there is nothing to choose', () => {
    expect(stopAtAngle(90, 1)).toBe(0);
    expect(stopFraction(0, 1)).toBe(0);
  });
});
