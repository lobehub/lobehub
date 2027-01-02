import { describe, expect, it } from 'vitest';

import { HANDOVER_WINDOW, markSkeletonVisible } from '../skeletonHandover';
import { sketchShift } from './clock';

describe('sketchShift', () => {
  it('starts a new wait at zero', () => {
    expect(sketchShift(10_000)).toBe(0);
  });

  it('goes on when one skeleton replaces another', () => {
    sketchShift(20_000);
    markSkeletonVisible(21_000);
    expect(sketchShift(21_100)).toBe(1100);
  });

  it('starts over once the handover window has passed', () => {
    sketchShift(30_000);
    markSkeletonVisible(31_000);
    expect(sketchShift(31_000 + HANDOVER_WINDOW)).toBe(0);
  });
});
