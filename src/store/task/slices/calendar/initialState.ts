import { createReplicaState, type ReplicaState } from '@/libs/replica';

import type { TaskCalendarData } from './fetch';

export interface TaskCalendarSliceState {
  /** Replica view of calendar months, one entry per request (`taskCalendarKey`). */
  taskCalendarMap: Record<string, TaskCalendarData>;
  /** Replica bookkeeping of `taskCalendarMap`. */
  taskCalendarReplica: ReplicaState<TaskCalendarData>;
}

export const initialTaskCalendarSliceState: TaskCalendarSliceState = {
  taskCalendarMap: {},
  taskCalendarReplica: createReplicaState<TaskCalendarData>(),
};
