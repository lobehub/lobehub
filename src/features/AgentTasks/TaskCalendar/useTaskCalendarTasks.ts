import { normalizeTaskListFilter, type TaskListFilter } from '@lobechat/types';

import { useClientDataSWR } from '@/libs/swr';
import { taskService } from '@/services/task';

import type { CalendarRange } from './calendarModel';

/** How often a calendar in view refetches its month: runs start and finish meanwhile. */
export const TASK_CALENDAR_REFRESH_MS = 60_000;

/** One request's page: the server's page cap. */
export const TASK_CALENDAR_PAGE_SIZE = 500;

/**
 * The most recurring tasks one calendar month walks to; past it the calendar
 * says it is partial.
 */
export const TASK_CALENDAR_MAX_TASKS = 1000;

export interface TaskCalendarQueryOptions {
  agentId?: string;
  /** The Tasks page filter, applied server-side exactly as the list applies it. */
  filter?: TaskListFilter;
  projectId?: string;
  range: CalendarRange;
}

type TaskListParams = Parameters<typeof taskService.list>[0];

/**
 * The `task.list` request behind one calendar month: the scope's recurring
 * tasks, as the scheduled table lists them, with the runs they started inside
 * the grid.
 */
export const buildTaskCalendarParams = ({
  agentId,
  filter,
  projectId,
  range,
}: TaskCalendarQueryOptions): TaskListParams => ({
  ...(agentId && !projectId ? { assigneeAgentId: agentId } : {}),
  automated: true,
  filter: normalizeTaskListFilter(filter),
  limit: TASK_CALENDAR_PAGE_SIZE,
  offset: 0,
  // Creation time never changes, so a row cannot move past the cursor while
  // the pages are walked (a run finishing bumps `updatedAt`).
  orderBy: 'createdAt',
  projectId,
  runsBetween: range,
});

type TaskListResult = Awaited<ReturnType<typeof taskService.list>>;

export interface TaskCalendarData {
  tasks: TaskListResult['data'];
  /** Some tasks or runs of the month were left out by the page or run caps. */
  truncated: boolean;
}

/**
 * Walk the month's pages with the list's keyset cursor (an offset page would
 * repeat or skip a row that moves mid-walk) up to `TASK_CALENDAR_MAX_TASKS`.
 */
export const fetchTaskCalendar = async (
  params: TaskListParams,
  fetchPage: (params: TaskListParams) => Promise<TaskListResult> = taskService.list,
): Promise<TaskCalendarData> => {
  const tasks: TaskListResult['data'] = [];
  let truncated = false;
  let page = await fetchPage(params);
  const total = page.total ?? 0;
  for (;;) {
    tasks.push(...page.data);
    if ('rangeRunsTruncated' in page && page.rangeRunsTruncated) truncated = true;
    const last = page.data.at(-1);
    if (!last || page.data.length < TASK_CALENDAR_PAGE_SIZE) break;
    if (tasks.length >= TASK_CALENDAR_MAX_TASKS) {
      truncated = truncated || total > tasks.length;
      break;
    }
    page = await fetchPage({
      ...params,
      after: { at: last.createdAt, seq: last.seq },
      offset: undefined,
    });
  }
  return { tasks, truncated };
};

export const useTaskCalendarTasks = (options: TaskCalendarQueryOptions) => {
  const params = buildTaskCalendarParams(options);

  // Runs start and finish in the background: the month refreshes when the
  // viewer comes back to it (the client SWR default) and each minute while it
  // stays in view, in step with the calendar's clock. A hidden tab is not polled.
  return useClientDataSWR(
    ['task-calendar', JSON.stringify(params)],
    () => fetchTaskCalendar(params),
    { refreshInterval: TASK_CALENDAR_REFRESH_MS },
  );
};
