import { describe, expect, it } from 'vitest';

import { contentRectIn, normalizeViewPoint } from '../coords';

describe('contentRectIn', () => {
  it('gives where a part of the picture shows in the view, letterbox included', () => {
    const view = { height: 1000, left: 10, top: 20, width: 1000 };
    // A 500x1000 picture shows as 500x1000 at x=260; its right half is 250 wide from x=510.
    expect(
      contentRectIn({ height: 1, width: 0.5, x: 0.5, y: 0 }, view, { height: 1000, width: 500 }),
    ).toEqual({ height: 1000, left: 510, top: 20, width: 250 });
  });
});

describe('normalizeViewPoint', () => {
  // A 1000x1000 view showing a 500x1000 (1:2) picture letterboxed to 500x1000 at x=250.
  const view = { height: 1000, left: 0, top: 0, width: 1000 };
  const content = { height: 1000, width: 500 };

  it('maps a point on the picture to 0..1 of the picture', () => {
    expect(normalizeViewPoint({ x: 500, y: 250 }, view, content)).toEqual({ x: 0.5, y: 0.25 });
    expect(normalizeViewPoint({ x: 250, y: 0 }, view, content)).toEqual({ x: 0, y: 0 });
  });

  it('returns undefined in the letterbox bars', () => {
    expect(normalizeViewPoint({ x: 100, y: 500 }, view, content)).toBeUndefined();
    expect(normalizeViewPoint({ x: 900, y: 500 }, view, content)).toBeUndefined();
  });

  it('clamps when asked, for a drag that leaves the picture', () => {
    expect(normalizeViewPoint({ x: 900, y: 1200 }, view, content, { clamp: true })).toEqual({
      x: 1,
      y: 1,
    });
  });

  it('accounts for the view offset on the page', () => {
    expect(normalizeViewPoint({ x: 550, y: 300 }, { ...view, left: 50, top: 50 }, content)).toEqual(
      { x: 0.5, y: 0.25 },
    );
  });
});
