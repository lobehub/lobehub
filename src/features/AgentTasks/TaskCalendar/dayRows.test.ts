import { describe, expect, it } from 'vitest';

import type { TaskListItem } from '@/store/task/slices/list/initialState';

import type { TaskCalendarEntry } from './calendarModel';
import { buildDayRows, classifyTaskCadence, summarizeGroupStatus } from './dayRows';

const task = (id: string): TaskListItem =>
  ({ id, identifier: id, participants: [], status: 'scheduled' }) as unknown as TaskListItem;

const planned = (t: TaskListItem, iso: string): TaskCalendarEntry => ({
  at: new Date(iso),
  kind: 'planned',
  task: t,
});

const ran = (
  t: TaskListItem,
  iso: string,
  outcome: 'failed' | 'running' | 'skipped' | 'succeeded',
): TaskCalendarEntry => ({
  at: new Date(iso),
  kind: 'run',
  outcome,
  run: { createdAt: new Date(iso) } as never,
  task: t,
});

const hourly = task('hourly');
const daily = task('daily');
const weekly = task('weekly');
const once = task('once');

const hourlyDay = Array.from({ length: 24 }, (_, hour) =>
  planned(hourly, `2026-12-02T${String(hour).padStart(2, '0')}:00:00Z`),
);
const dailyMonth = Array.from({ length: 5 }, (_, day) =>
  planned(daily, `2026-12-0${day + 2}T09:00:00Z`),
);
const weeklyMonth = [
  planned(weekly, '2026-12-02T10:00:00Z'),
  planned(weekly, '2026-12-09T10:00:00Z'),
  planned(weekly, '2026-12-16T10:00:00Z'),
];

describe('classifyTaskCadence', () => {
  it('ranks tasks by how often they run across the grid', () => {
    const cadence = classifyTaskCadence([
      ...hourlyDay,
      ...dailyMonth,
      ...weeklyMonth,
      planned(once, '2026-12-03T08:00:00Z'),
    ]);
    expect(cadence.get('hourly')).toBe('frequent');
    expect(cadence.get('daily')).toBe('routine');
    expect(cadence.get('weekly')).toBe('notable');
    expect(cadence.get('once')).toBe('notable');
  });

  it('reads the typical gap, so one missed run does not demote a daily task', () => {
    const cadence = classifyTaskCadence([
      planned(daily, '2026-12-01T09:00:00Z'),
      planned(daily, '2026-12-02T09:00:00Z'),
      planned(daily, '2026-12-03T09:00:00Z'),
      planned(daily, '2026-12-10T09:00:00Z'),
    ]);
    expect(cadence.get('daily')).toBe('routine');
  });
});

describe('summarizeGroupStatus', () => {
  it('shows the outcome most worth a look and counts failures', () => {
    expect(
      summarizeGroupStatus([
        ran(hourly, '2026-12-02T00:00:00Z', 'succeeded'),
        ran(hourly, '2026-12-02T01:00:00Z', 'failed'),
        planned(hourly, '2026-12-02T02:00:00Z'),
      ]),
    ).toEqual({ failed: 1, status: 'failed' });
    expect(summarizeGroupStatus([planned(hourly, '2026-12-02T02:00:00Z')])).toEqual({
      failed: 0,
      status: 'planned',
    });
  });
});

describe('buildDayRows', () => {
  it('folds a frequent task into one line and puts rare tasks first', () => {
    const day = [...hourlyDay, dailyMonth[0], weeklyMonth[0]].sort(
      (a, b) => a.at.getTime() - b.at.getTime(),
    );
    const cadence = classifyTaskCadence([...hourlyDay, ...dailyMonth, ...weeklyMonth]);

    const rows = buildDayRows(day, cadence);

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ cadence: 'notable', kind: 'entry' });
    expect(rows[0].kind === 'entry' && rows[0].entry.task.id).toBe('weekly');
    expect(rows[1]).toMatchObject({ cadence: 'routine', kind: 'entry' });
    expect(rows[2]).toMatchObject({ kind: 'group', status: 'planned' });
    expect(rows[2].kind === 'group' && rows[2].entries).toHaveLength(24);
  });

  it('shows a lone run of a frequent task as a plain line', () => {
    const cadence = classifyTaskCadence(hourlyDay);
    const rows = buildDayRows([hourlyDay[23]], cadence);
    expect(rows).toEqual([{ cadence: 'routine', entry: hourlyDay[23], kind: 'entry' }]);
  });
});
