import { describe, expect, it } from 'vitest';

import { seatBust } from './seatBust';

const canvas = { height: 1024, width: 1024 };

describe('seatBust', () => {
  it('rests a bust that ends above the canvas edge on the bottom of a square', () => {
    const box = seatBust({ height: 800, left: 180, top: 100, width: 720 }, canvas);

    expect(box).toEqual({ height: 848, left: 116, top: 52, width: 848 });
    expect(box.top + box.height).toBe(900);
  });

  it('never grows past the source canvas', () => {
    const box = seatBust({ height: 1000, left: 0, top: 24, width: 1024 }, canvas);

    expect(box).toEqual({ height: 1024, left: 0, top: 0, width: 1024 });
  });

  it('keeps an off-center bust inside the canvas', () => {
    const box = seatBust({ height: 900, left: 500, top: 124, width: 524 }, canvas);

    expect(box.left + box.width).toBe(1024);
  });
});
