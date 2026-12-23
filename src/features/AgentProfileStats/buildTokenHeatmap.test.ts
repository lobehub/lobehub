import dayjs from 'dayjs';
import { describe, expect, it } from 'vitest';

import { buildTokenHeatmap } from './buildTokenHeatmap';

describe('buildTokenHeatmap', () => {
  const today = dayjs('2026-12-12T15:00:00');

  it('covers every day from a year back through today', () => {
    const cells = buildTokenHeatmap([], today);

    expect(cells[0].date).toBe('2025-12-12');
    expect(cells.at(-1)!.date).toBe('2026-12-12');
    expect(cells).toHaveLength(366);
    expect(cells.every((cell) => cell.count === 0 && cell.level === 0)).toBe(true);
  });

  it('scales levels against the busiest day and keeps a small day visible', () => {
    const cells = buildTokenHeatmap(
      [
        { date: '2026-12-01', tokens: 1 },
        { date: '2026-12-02', tokens: 500 },
        { date: '2026-12-03', tokens: 1000 },
      ],
      today,
    );
    const byDate = new Map(cells.map((cell) => [cell.date, cell]));

    expect(byDate.get('2026-12-01')).toEqual({ count: 1, date: '2026-12-01', level: 1 });
    expect(byDate.get('2026-12-02')!.level).toBe(2);
    expect(byDate.get('2026-12-03')!.level).toBe(4);
    expect(byDate.get('2026-12-04')!.level).toBe(0);
  });

  it('drops days outside the window', () => {
    const cells = buildTokenHeatmap([{ date: '2024-01-01', tokens: 9 }], today);

    expect(cells.some((cell) => cell.count > 0)).toBe(false);
  });
});
