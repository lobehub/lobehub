import { describe, expect, it } from 'vitest';

import { historyByDay } from './historyByDay';

describe('historyByDay', () => {
  it('lists every skill of every run under its day, in the order the runs come', () => {
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime();
    const days = historyByDay([
      { at: at(26, 12), changes: [{ direction: 'up', name: 'a' }], trigger: 'auto' },
      {
        at: at(26, 9),
        changes: [
          { direction: 'down', name: 'b' },
          { direction: 'up', name: 'a' },
        ],
        trigger: 'manual',
      },
      { at: at(25, 9), changes: [{ direction: 'down', name: 'c' }], trigger: 'auto' },
    ]);

    expect(days.map(({ day, items }) => [day, items.map(({ name }) => name)])).toEqual([
      ['2026-12-26', ['a', 'b', 'a']],
      ['2026-12-25', ['c']],
    ]);
    expect(new Set(days.flatMap(({ items }) => items.map(({ key }) => key))).size).toBe(4);
  });
});
