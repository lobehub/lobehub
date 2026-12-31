import { taskService } from '@/services/task';

/** One request's page: the server's page cap. */
export const TASK_CALENDAR_PAGE_SIZE = 500;

/**
 * The most recurring tasks one calendar month walks to; past it the calendar
 * says it is partial.
 */
export const TASK_CALENDAR_MAX_TASKS = 1000;

export type TaskCalendarParams = Parameters<typeof taskService.list>[0];
type TaskListParams = TaskCalendarParams;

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
