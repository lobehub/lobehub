import { describe, expect, it } from 'vitest';

import { toPaperColor } from './sheetPaper';

describe('toPaperColor', () => {
  it('averages corners that are one light flat colour', () => {
    expect(
      toPaperColor([
        [239, 237, 226, 255],
        [241, 238, 227, 255],
        [239, 237, 225, 255],
        [241, 237, 228, 255],
      ]),
    ).toBe('rgb(240 237 227)');
  });

  it.each([
    ['a photo with different corners', [240, 240, 240, 255], [120, 200, 90, 255]],
    ['a dark background', [20, 20, 24, 255], [20, 20, 24, 255]],
    ['a transparent picture', [0, 0, 0, 0], [0, 0, 0, 0]],
  ])('keeps the default paper for %s', (_, first, second) => {
    expect(toPaperColor([first, second])).toBeUndefined();
  });
});
