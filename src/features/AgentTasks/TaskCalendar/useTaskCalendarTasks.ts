import { normalizeTaskListFilter, type TaskListFilter } from '@lobechat/types';
import { useMemo } from 'react';

import type { taskService } from '@/services/task';
import { useTaskStore } from '@/store/task';
import {
  TASK_CALENDAR_PAGE_SIZE,
  type TaskCalendarData,
  taskCalendarKey,
} from '@/store/task/slices/calendar';

import type { CalendarRange } from './calendarModel';

export {
  fetchTaskCalendar,
  TASK_CALENDAR_MAX_TASKS,
  TASK_CALENDAR_PAGE_SIZE,
  TASK_CALENDAR_REFRESH_MS,
  type TaskCalendarData,
} from '@/store/task/slices/calendar';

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

/**
 * One calendar month, read through the task store's live replica: a run starting or finishing
 * re-reads it, and without push it refreshes each minute while in view.
 */
export const useTaskCalendarTasks = (options: TaskCalendarQueryOptions) => {
  const params = buildTaskCalendarParams(options);
  const key = taskCalendarKey(params);
  // The params object is rebuilt each render; the sync keys it by value.
  const stableParams = useMemo(() => params, [key]);
  const useFetchTaskCalendar = useTaskStore((s) => s.useFetchTaskCalendar);
  const sync = useFetchTaskCalendar(stableParams);
  const data: TaskCalendarData | undefined = useTaskStore((s) => s.taskCalendarMap[key]);

  return {
    data,
    error: sync.error,
    isLoading: data === undefined && sync.error == null,
    mutate: sync.revalidate,
  };
};
