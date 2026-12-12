import type { TaskListFilter } from '@lobechat/types';
import { ActionIcon, Button, Center, Empty, Flexbox, Popover, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs, { type Dayjs } from 'dayjs';
import { CalendarClockIcon, ChevronLeft, ChevronRight, Info, Plus } from 'lucide-react';
import { memo, type ReactNode, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { normalizeDayjsLocale } from '@/utils/dayjsLocale';

import type { TaskItemRouteScope } from '../features/AgentTaskItem';
import { CalendarEntryCard, CalendarGroupRow } from './CalendarEntryCard';
import {
  buildMonthGrid,
  collectScheduledEntries,
  dayKey,
  formatViewerTimezone,
  groupEntriesByDay,
  resolveWeekStart,
  weeklySchedulePatternFor,
} from './calendarModel';
import { buildDayRows, type CalendarDayRow, classifyTaskCadence, dayRowKey } from './dayRows';
import { useTaskCalendarTasks } from './useTaskCalendarTasks';

/** How often the calendar's clock advances: today's highlight and which runs are still ahead. */
const CLOCK_TICK_MS = 60_000;

/** Lines the "+N" popover lists before naming how many more there are. */
const POPOVER_MAX_ROWS = 100;

/** Lines a day cell shows before folding the rest behind "+N". */
const VISIBLE_ROWS_PER_DAY = 3;

const styles = stylex.create({
  cell: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 1,
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    minHeight: 120,
    minWidth: 0,
    padding: 6,
  },
  dayHead: {
    alignItems: 'center',
    display: 'flex',
    justifyContent: 'space-between',
    minHeight: 22,
  },
  dayNumber: {
    alignItems: 'center',
    borderRadius: 11,
    color: cssVar.colorTextSecondary,
    display: 'inline-flex',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
    height: 22,
    justifyContent: 'center',
    minWidth: 22,
    paddingInline: 4,
  },
  grid: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: 1,
    borderRadius: 8,
    display: 'grid',
    gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
    overflow: 'hidden',
  },
  more: {
    backgroundColor: 'transparent',
    borderStyle: 'none',
    color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorText },
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 12,
    paddingBlock: 0,
    paddingInline: 4,
    textAlign: 'start',
  },
  month: {
    color: cssVar.colorText,
    fontSize: 15,
    fontVariantNumeric: 'tabular-nums',
    fontWeight: 500,
    marginInline: 8,
  },
  outside: {
    backgroundColor: cssVar.colorFillQuaternary,
  },
  today: {
    backgroundColor: cssVar.colorPrimaryBg,
  },
  todayNumber: {
    backgroundColor: cssVar.colorPrimary,
    color: cssVar.colorTextLightSolid,
    fontWeight: 600,
  },
  weekday: {
    borderInlineStartColor: cssVar.colorBorderSecondary,
    borderInlineStartStyle: 'solid',
    borderInlineStartWidth: 1,
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    paddingBlock: 6,
    paddingInline: 8,
  },
});

interface DayCellProps {
  day: Dayjs;
  inMonth: boolean;
  isToday: boolean;
  /** Set on today and later days: creates a task scheduled on this weekday. */
  onCreate?: (schedulePattern: string) => void;
  routeScope: TaskItemRouteScope;
  rows: CalendarDayRow[];
}

interface DayRowsListProps {
  renderRow: (row: CalendarDayRow) => ReactNode;
  rows: CalendarDayRow[];
  title: string;
}

/** Every line of one day, as the "+N" popover lists them. */
const DayRowsList = ({ renderRow, rows, title }: DayRowsListProps) => {
  const { t } = useTranslation('chat');
  return (
    <Flexbox gap={4} style={{ maxHeight: 360, overflowY: 'auto' }} width={240}>
      <Text fontSize={12} type={'secondary'} weight={500}>
        {title}
      </Text>
      {rows.slice(0, POPOVER_MAX_ROWS).map(renderRow)}
      {rows.length > POPOVER_MAX_ROWS && (
        <Text fontSize={12} type={'secondary'}>
          {t('taskList.calendar.more', { count: rows.length - POPOVER_MAX_ROWS })}
        </Text>
      )}
    </Flexbox>
  );
};

const DayCell = memo<DayCellProps>(({ day, rows, inMonth, isToday, onCreate, routeScope }) => {
  const { t, i18n } = useTranslation('chat');
  const locale = normalizeDayjsLocale(i18n.language);
  const visible = rows.slice(0, VISIBLE_ROWS_PER_DAY);
  const hidden = rows.length - visible.length;
  const renderRow = (row: CalendarDayRow) =>
    row.kind === 'group' ? (
      <CalendarGroupRow key={dayRowKey(row)} routeScope={routeScope} row={row} />
    ) : (
      <CalendarEntryCard
        cadence={row.cadence}
        entry={row.entry}
        key={dayRowKey(row)}
        routeScope={routeScope}
      />
    );

  return (
    <div
      aria-current={isToday ? 'date' : undefined}
      {...stylex.props(styles.cell, !inMonth && styles.outside, isToday && styles.today)}
      data-day={dayKey(day)}
    >
      <div {...stylex.props(styles.dayHead)}>
        <span {...stylex.props(styles.dayNumber, isToday && styles.todayNumber)}>{day.date()}</span>
        {onCreate && (
          <ActionIcon
            aria-label={t('taskList.calendar.createOnDay')}
            icon={Plus}
            size={'small'}
            title={t('taskList.calendar.createOnDay')}
            onClick={() => onCreate(weeklySchedulePatternFor(day))}
          />
        )}
      </div>
      {visible.map(renderRow)}
      {hidden > 0 && (
        <Popover
          arrow={false}
          placement={'bottom'}
          trigger={['click']}
          content={
            // One element per closed popover: the cards are built only when
            // the popover mounts its content.
            <DayRowsList
              renderRow={renderRow}
              rows={rows}
              title={day.locale(locale).format(t('taskList.calendar.dayFormat'))}
            />
          }
        >
          <button type={'button'} {...stylex.props(styles.more)}>
            {t('taskList.calendar.more', { count: hidden })}
          </button>
        </Popover>
      )}
    </div>
  );
});

DayCell.displayName = 'TaskCalendarDayCell';

const CalendarSkeleton = () => (
  <Flexbox gap={8}>
    <Skeleton height={32} width={'100%'} />
    <Skeleton height={480} width={'100%'} />
  </Flexbox>
);

export interface TaskCalendarProps {
  agentId?: string;
  /** Offers creating the first automated task from the empty scheduled calendar. */
  canCreate?: boolean;
  filter?: TaskListFilter;
  /** Opens the scheduled-task form, its schedule optionally prefilled from a day. */
  onCreateScheduled?: (schedulePattern?: string) => void;
  projectId?: string;
  routeScope: TaskItemRouteScope;
}

/**
 * The scheduled tasks' month calendar: each recurring task's past runs (with
 * their result and note) and its planned ones. Only recurring tasks have a
 * time, so ordinary tasks have no calendar. Days follow the viewer's local
 * timezone, which the header names.
 */
const TaskCalendar = memo<TaskCalendarProps>(
  ({ agentId, canCreate, filter, onCreateScheduled, projectId, routeScope }) => {
    const { t, i18n } = useTranslation('chat');
    const locale = normalizeDayjsLocale(i18n.language);
    // "Now" for today's highlight, the timezone label and where planned runs
    // begin. It advances each minute, so a calendar left open stays current.
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
      const timer = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
      return () => clearInterval(timer);
    }, []);
    const [month, setMonth] = useState(() => dayjs(now).startOf('month'));
    const weekStartsOn = resolveWeekStart(i18n.language);
    const grid = useMemo(() => buildMonthGrid(month, weekStartsOn), [month, weekStartsOn]);
    const range = useMemo(() => ({ from: grid.from, to: grid.to }), [grid]);

    const { data, error, isLoading, mutate } = useTaskCalendarTasks({
      agentId,
      filter,
      projectId,
      range,
    });

    // Normalized once: every read below goes through this list.
    const tasks = useMemo(() => data?.tasks ?? [], [data]);
    const { rowsByDay, planTruncated } = useMemo(() => {
      const { entries, truncated } = collectScheduledEntries(tasks, range, now);
      // Cadence is judged across the whole grid, so a task reads the same on every day.
      const cadence = classifyTaskCadence(entries);
      const byDay = new Map<string, CalendarDayRow[]>();
      for (const [key, dayEntries] of groupEntriesByDay(entries))
        byDay.set(key, buildDayRows(dayEntries, cadence));
      return { planTruncated: truncated, rowsByDay: byDay };
    }, [now, range, tasks]);

    const todayKey = dayKey(now);
    const weekdays = grid.weeks[0].map((day) => day.locale(locale).format('ddd'));
    const isEmptySchedule = !filter && !!data && tasks.length === 0;

    return (
      <Flexbox gap={12}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
          <Flexbox horizontal align={'center'} gap={4}>
            <ActionIcon
              icon={ChevronLeft}
              size={'small'}
              title={t('taskList.calendar.prevMonth')}
              onClick={() => setMonth((current) => current.subtract(1, 'month'))}
            />
            <ActionIcon
              icon={ChevronRight}
              size={'small'}
              title={t('taskList.calendar.nextMonth')}
              onClick={() => setMonth((current) => current.add(1, 'month'))}
            />
            <span aria-level={2} role={'heading'} {...stylex.props(styles.month)}>
              {month.locale(locale).format(t('taskList.calendar.monthFormat'))}
            </span>
            <Button size={'small'} onClick={() => setMonth(dayjs(now).startOf('month'))}>
              {t('taskList.calendar.today')}
            </Button>
          </Flexbox>
          <Text fontSize={12} type={'secondary'}>
            {t('taskList.calendar.timezone', { timezone: formatViewerTimezone(range) })}
          </Text>
        </Flexbox>
        {(data?.truncated || planTruncated) && (
          <Flexbox horizontal align={'center'} gap={6} style={{ fontSize: 12 }}>
            <Info color={cssVar.colorWarning} size="1em" />
            <Text fontSize={12} type={'secondary'}>
              {t('taskList.calendar.truncated')}
            </Text>
          </Flexbox>
        )}
        <AsyncBoundary
          data={data}
          error={error}
          errorVariant={'block'}
          isEmpty={isEmptySchedule}
          isLoading={isLoading}
          loading={<CalendarSkeleton />}
          empty={
            <Center height={'60vh'} width={'100%'}>
              <Empty
                description={t('taskList.calendar.empty.description')}
                icon={CalendarClockIcon}
                title={t('taskList.calendar.empty.title')}
                action={
                  canCreate && onCreateScheduled ? (
                    <Button icon={Plus} variant={'primary'} onClick={() => onCreateScheduled()}>
                      {t('taskList.calendar.empty.create')}
                    </Button>
                  ) : undefined
                }
              />
            </Center>
          }
          onRetry={() => mutate()}
        >
          <div role={'grid'} {...stylex.props(styles.grid)}>
            {weekdays.map((weekday) => (
              <div key={weekday} role={'columnheader'} {...stylex.props(styles.weekday)}>
                {weekday}
              </div>
            ))}
            {grid.weeks.flat().map((day) => {
              const key = dayKey(day);
              return (
                <DayCell
                  day={day}
                  inMonth={day.month() === month.month()}
                  isToday={key === todayKey}
                  key={key}
                  routeScope={routeScope}
                  rows={rowsByDay.get(key) ?? []}
                  onCreate={
                    canCreate && onCreateScheduled && key >= todayKey
                      ? onCreateScheduled
                      : undefined
                  }
                />
              );
            })}
          </div>
        </AsyncBoundary>
      </Flexbox>
    );
  },
);

TaskCalendar.displayName = 'TaskCalendar';

export default TaskCalendar;
