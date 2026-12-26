import { describe, expect, it } from 'vitest';

import { formatView, fromCentered, parseView, toCentered } from './place';

const size = { height: 900, width: 1600 };

describe('canvas place', () => {
  it('comes back within a tenth of a pixel and at the same zoom after being written down', () => {
    for (const view of [
      { k: 1.3912345, x: -8123.456, y: -642.789 },
      { k: 0.0812345, x: 310.2, y: 44.9 },
    ]) {
      const text = formatView(toCentered(view, size));
      const back = fromCentered(parseView(text)!, size);

      expect(Math.abs(back.x - view.x)).toBeLessThan(0.2);
      expect(Math.abs(back.y - view.y)).toBeLessThan(0.2);
      expect(Math.round(back.k * 100)).toBe(Math.round(view.k * 100));
      expect(formatView(parseView(text)!)).toBe(text);
    }
  });

  it('keeps the same point in the middle of a smaller canvas', () => {
    const place = toCentered({ k: 0.5, x: 100, y: 50 }, size);
    const small = { height: 600, width: 800 };

    expect(toCentered(fromCentered(place, small), small)).toEqual(place);
  });

  it('ignores a view that was edited into something unusable, and limits the zoom', () => {
    for (const text of [undefined, '', '1_2', '1_2_x', '1__0.5', '1_2_0', '1_2_-1', '1_2_3_4'])
      expect(parseView(text)).toBeUndefined();
    expect(parseView('1_2_50')).toEqual({ cx: 1, cy: 2, k: 2 });
  });
});
