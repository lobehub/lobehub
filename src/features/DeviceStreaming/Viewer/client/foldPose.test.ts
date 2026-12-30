import { describe, expect, it } from 'vitest';

import { foldPose } from './foldPose';

const size = { depth: 32, halfWidth: 490, spine: 12 };
/** Where the display faces, 0 being the eye: the right inner half and the outer display. */
const facing = ({ fold, yaw }: ReturnType<typeof foldPose>) => ({
  inner: Math.cos(yaw),
  outer: -Math.cos(yaw + fold),
});

describe('foldPose', () => {
  it('shows the outer display when closed and the whole inner one when open', () => {
    const closed = foldPose(0, 0, size);
    expect(facing(closed).outer).toBeCloseTo(1);
    expect(closed.width).toBeCloseTo(502);
    const open = foldPose(180, 0, size);
    expect(facing(open).inner).toBeCloseTo(1);
    expect(open.width).toBeCloseTo(980);
    expect(open.x).toBeCloseTo(0);
  });

  it('opens like a book, both inner halves turned the same way to the eye', () => {
    for (const angle of [90, 120, 150]) {
      const { fold, yaw } = foldPose(angle, 0, size);
      expect(yaw + fold).toBeCloseTo(-yaw);
    }
  });

  it('turns the outer display to the eye at any angle', () => {
    for (const angle of [0, 60, 130]) expect(facing(foldPose(angle, 1, size)).outer).toBeCloseTo(1);
  });

  it('moves without a jump while the device opens', () => {
    let last = foldPose(0, 0, size);
    for (let angle = 1; angle <= 180; angle++) {
      const next = foldPose(angle, 0, size);
      expect(Math.abs(next.yaw - last.yaw)).toBeLessThan(0.05);
      expect(Math.abs(next.x - last.x)).toBeLessThan(20);
      last = next;
    }
  });
});
