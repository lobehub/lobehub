import { describe, expect, it } from 'vitest';

import { flingTarget, rubberBand, stepSpring, wheelTarget } from './drum';

const five = [{}, {}, { disabled: true }, {}, {}];

describe('model drum motion', () => {
  it('lands a fling ahead of where it was released, skipping disabled names', () => {
    expect(flingTarget(five, 0.4, 0)).toBe(0);
    expect(flingTarget(five, 0.6, 0)).toBe(1);
    // 1.2 + 5 names/s * 0.2 s = 2.2 → 2 is disabled, so it carries on to 3.
    expect(flingTarget(five, 1.2, 5)).toBe(3);
    expect(flingTarget(five, 3.8, -10)).toBe(1);
    expect(flingTarget(five, 4, 40)).toBe(4);
  });

  it('resists a drag past either end', () => {
    expect(rubberBand(2.5, 4)).toBe(2.5);
    expect(rubberBand(-1, 4)).toBeCloseTo(-0.3);
    expect(rubberBand(5, 4)).toBeCloseTo(4.3);
  });

  it('never swallows a short wheel flick', () => {
    expect(wheelTarget(five, 0, 0.25)).toBe(1);
    expect(wheelTarget(five, 1, 0.7)).toBe(0);
    expect(wheelTarget(five, 1, 1.1)).toBe(1);
    expect(wheelTarget(five, 4, 4.3)).toBe(4);
  });

  it('decelerates into the target without passing it', () => {
    const motion = { pos: 0, target: 3, vel: 0 };
    let previous = 0;
    let previousStep = Infinity;
    let rested = false;
    for (let frame = 0; frame < 120 && !rested; frame += 1) {
      rested = stepSpring(motion, 1 / 60);
      const step = motion.pos - previous;
      expect(motion.pos).toBeLessThanOrEqual(3);
      // The resting frame snaps the last thousandth, which is not motion.
      if (frame > 6 && !rested) expect(step).toBeLessThanOrEqual(previousStep + 1e-9);
      previousStep = step;
      previous = motion.pos;
    }
    expect(rested).toBe(true);
    expect(motion.pos).toBe(3);
  });
});
