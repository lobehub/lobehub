import type { TaskListItem } from '@/store/task/slices/list/initialState';

import type { CalendarRunOutcome, TaskCalendarEntry } from './calendarModel';

/**
 * How much room a task's entries get on the calendar, from how often it runs.
 * The rarer a task, the more each of its runs matters:
 *
 * - `notable`: weekly or rarer (or a single run in view). Full card with its note.
 * - `routine`: about daily. One quiet line per run, no note.
 * - `frequent`: several times a day. One folded line per day with a run count.
 */
export type CalendarCadence = 'frequent' | 'notable' | 'routine';

const HOUR_MS = 60 * 60 * 1000;

/** A typical gap shorter than this means the task runs several times a day. */
const FREQUENT_GAP_MS = 20 * HOUR_MS;

/** A typical gap shorter than this (and not frequent) means a daily-ish routine. */
const ROUTINE_GAP_MS = 6 * 24 * HOUR_MS;

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Each task's cadence from the typical gap between its entries across the
 * whole grid, past runs and planned ones alike. The median ignores a missed
 * run or a manual extra one.
 */
export const classifyTaskCadence = (
  entries: readonly TaskCalendarEntry[],
): Map<string, CalendarCadence> => {
  const times = new Map<string, number[]>();
  for (const entry of entries) {
    const list = times.get(entry.task.id) ?? [];
    list.push(entry.at.getTime());
    times.set(entry.task.id, list);
  }

  const cadence = new Map<string, CalendarCadence>();
  for (const [taskId, list] of times) {
    if (list.length < 2) {
      cadence.set(taskId, 'notable');
      continue;
    }
    list.sort((a, b) => a - b);
    const gaps: number[] = [];
    for (let i = 1; i < list.length; i++) gaps.push(list[i] - list[i - 1]);
    const gap = median(gaps);
    cadence.set(
      taskId,
      gap < FREQUENT_GAP_MS ? 'frequent' : gap < ROUTINE_GAP_MS ? 'routine' : 'notable',
    );
  }
  return cadence;
};

export type CalendarGroupStatus = CalendarRunOutcome | 'planned';

/** Which outcome a folded line shows: the one most worth a look. */
const STATUS_PRIORITY: CalendarGroupStatus[] = [
  'failed',
  'running',
  'succeeded',
  'skipped',
  'planned',
];

export const summarizeGroupStatus = (
  entries: readonly TaskCalendarEntry[],
): { failed: number; status: CalendarGroupStatus } => {
  const seen = new Set<CalendarGroupStatus>();
  let failed = 0;
  for (const entry of entries) {
    const status = entry.kind === 'run' ? entry.outcome : 'planned';
    if (status === 'failed') failed += 1;
    seen.add(status);
  }
  const status = STATUS_PRIORITY.find((candidate) => seen.has(candidate)) ?? 'planned';
  return { failed, status };
};

export type CalendarDayRow =
  | { cadence: 'notable' | 'routine'; entry: TaskCalendarEntry; kind: 'entry' }
  | {
      entries: TaskCalendarEntry[];
      failed: number;
      kind: 'group';
      status: CalendarGroupStatus;
      task: TaskListItem;
    };

const CADENCE_ORDER: Record<CalendarCadence, number> = { frequent: 2, notable: 0, routine: 1 };

const rowCadence = (row: CalendarDayRow): CalendarCadence =>
  row.kind === 'group' ? 'frequent' : row.cadence;

const rowTime = (row: CalendarDayRow): number =>
  (row.kind === 'group' ? row.entries[0] : row.entry).at.getTime();

/**
 * One day's lines: rare tasks first and in full, daily ones as quiet lines,
 * and each frequent task folded into one line with its run count. Within a
 * tier, lines keep time order. `entries` is one day, already in time order.
 */
export const buildDayRows = (
  entries: readonly TaskCalendarEntry[],
  cadence: ReadonlyMap<string, CalendarCadence>,
): CalendarDayRow[] => {
  const rows: CalendarDayRow[] = [];
  const groups = new Map<string, TaskCalendarEntry[]>();

  for (const entry of entries) {
    const tier = cadence.get(entry.task.id) ?? 'notable';
    if (tier !== 'frequent') {
      rows.push({ cadence: tier, entry, kind: 'entry' });
      continue;
    }
    const group = groups.get(entry.task.id);
    if (group) group.push(entry);
    else groups.set(entry.task.id, [entry]);
  }

  for (const group of groups.values()) {
    // A lone run of a frequent task that day reads as a plain line.
    if (group.length === 1) {
      rows.push({ cadence: 'routine', entry: group[0], kind: 'entry' });
      continue;
    }
    rows.push({
      entries: group,
      kind: 'group',
      task: group[0].task,
      ...summarizeGroupStatus(group),
    });
  }

  return rows.sort(
    (a, b) =>
      CADENCE_ORDER[rowCadence(a)] - CADENCE_ORDER[rowCadence(b)] || rowTime(a) - rowTime(b),
  );
};

export const dayRowKey = (row: CalendarDayRow): string =>
  row.kind === 'group'
    ? `group:${row.task.id}`
    : `${row.entry.kind}:${row.entry.task.id}:${row.entry.at.getTime()}`;
