import { defineReplica } from '@/libs/replica';

import type { TaskCalendarData, TaskCalendarParams } from './fetch';

/** Entry key of one calendar month: its whole `task.list` request. */
export const taskCalendarKey = (params: TaskCalendarParams): string => JSON.stringify(params);

/**
 * One month of the task calendar (`taskCalendarMap[key]`). Runs move it on every tick, so a
 * reload re-reads it rather than painting an old month: it stays in memory.
 */
export const taskCalendarResource = defineReplica<TaskCalendarParams, TaskCalendarData>({
  key: taskCalendarKey,
  name: 'taskCalendar',
  storage: 'memory',
  version: 1,
});
