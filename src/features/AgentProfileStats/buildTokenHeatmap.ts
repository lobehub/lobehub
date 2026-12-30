import type { AgentProfileStatsDay } from '@lobechat/types';
import dayjs from 'dayjs';

export interface TokenHeatmapCell {
  count: number;
  date: string;
  level: number;
}

/**
 * One cell per day from a year before `today` through `today`, its level scaled
 * 1-4 against the busiest day so a light agent still shows its pattern. Days the
 * server left out (no usage) read as level 0.
 */
export const buildTokenHeatmap = (
  daily: AgentProfileStatsDay[],
  today: dayjs.Dayjs = dayjs(),
): TokenHeatmapCell[] => {
  const tokensByDate = new Map(daily.map(({ date, tokens }) => [date, tokens]));
  const peak = Math.max(0, ...daily.map(({ tokens }) => tokens));
  const end = today.startOf('day');

  const cells: TokenHeatmapCell[] = [];
  for (let day = end.subtract(1, 'year'); !day.isAfter(end); day = day.add(1, 'day')) {
    const date = day.format('YYYY-MM-DD');
    const count = tokensByDate.get(date) ?? 0;
    const level =
      count > 0 && peak > 0 ? Math.min(4, Math.max(1, Math.ceil((count / peak) * 4))) : 0;
    cells.push({ count, date, level });
  }
  return cells;
};
