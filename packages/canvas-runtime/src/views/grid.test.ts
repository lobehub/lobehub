import { describe, expect, it } from 'vitest';

import { gridLayout, gridTemplate } from './grid';

describe('gridLayout', () => {
  it.each([
    [{}, { columns: 3 }],
    [{ columns: '3' }, { columns: 3 }],
    [{ rows: 4 }, { columns: 4 }],
    [{ columns: '1', rows: 4 }, { columns: 1 }],
    [{ rows: 9 }, { columns: 4 }],
    [{ rows: 0 }, { columns: 1 }],
    [{ 'max-item-width': 240 }, { columns: 3, maxItemWidth: 240 }],
  ])('%o lays out as %o', (props, want) => {
    expect(gridLayout(props)).toEqual(want);
  });
});

describe('gridTemplate', () => {
  it('uses the column classes when there is no item width', () => {
    expect(gridTemplate({ columns: 2 }, 12)).toBeUndefined();
  });

  it('keeps an item-width grid within its column count, as the old Grid did', () => {
    expect(gridTemplate({ columns: 2, maxItemWidth: 200 }, 16)).toBe(
      'repeat(auto-fill, minmax(max(min(200px, 100%), calc((100% - 1 * 16px) / 2)), 1fr))',
    );
  });
});
