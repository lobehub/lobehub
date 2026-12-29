import { createReplicaSlice, recordLens, type ReplicaSyncResult } from '@/libs/replica';
import type { StoreSetter } from '@/store/types';

import type { TaskStore } from '../../store';
import { fetchTaskCalendar, type TaskCalendarData, type TaskCalendarParams } from './fetch';
import { taskCalendarResource } from './projection';

/** How often a calendar in view re-reads its month while run notices are not live. */
export const TASK_CALENDAR_REFRESH_MS = 60_000;

type Setter = StoreSetter<TaskStore>;

export const createTaskCalendarSlice = (set: Setter, get: () => TaskStore, _api?: unknown) =>
  new TaskCalendarActionImpl(set, get, _api);

export class TaskCalendarActionImpl {
  readonly #calendar;

  constructor(set: Setter, get: () => TaskStore, _api?: unknown) {
    void _api;
    this.#calendar = createReplicaSlice(taskCalendarResource, {
      actionPrefix: 'taskCalendar',
      fetcher: (params) => fetchTaskCalendar(params),
      get,
      // Runs start and finish in the background: each one re-reads the month at once. Without
      // push the month refreshes each minute in view, in step with the calendar's clock.
      live: { fallbackMs: TASK_CALENDAR_REFRESH_MS, topics: [{ kind: 'operation' }] },
      set,
      stateKey: 'taskCalendarReplica',
      view: recordLens<TaskStore, TaskCalendarData>('taskCalendarMap'),
    });
  }

  /** Fetch orchestration only; the caller reads the month through `taskCalendarMap`. */
  useFetchTaskCalendar = (params: TaskCalendarParams | null): ReplicaSyncResult =>
    this.#calendar.useSync(params);
}

export type TaskCalendarSliceAction = Pick<TaskCalendarActionImpl, keyof TaskCalendarActionImpl>;
