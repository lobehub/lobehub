import type { SetTaskScheduleParams } from './types';

/** The `tasks.config.schedule` keys `setTaskSchedule` writes. */
export interface ScheduleConfigPatch {
  maxExecutions?: number | null;
  notifyOnSuccess?: boolean;
}

/**
 * The `config.schedule` patch for a `setTaskSchedule` call, pushing a line per
 * changed key onto `changes`. Both keys go out in one patch: two concurrent
 * merges of the same JSONB pocket could each drop the other's key.
 *
 * @returns undefined when the call touches neither key
 */
export const buildScheduleConfigPatch = (
  params: Pick<SetTaskScheduleParams, 'maxExecutions' | 'notifyOnSuccess'>,
  changes: string[],
): ScheduleConfigPatch | undefined => {
  const patch: ScheduleConfigPatch = {};
  if (params.maxExecutions !== undefined) {
    patch.maxExecutions = params.maxExecutions;
    changes.push(
      params.maxExecutions === null
        ? 'max executions cleared (unlimited)'
        : `max executions → ${params.maxExecutions}`,
    );
  }
  if (typeof params.notifyOnSuccess === 'boolean') {
    patch.notifyOnSuccess = params.notifyOnSuccess;
    changes.push(
      params.notifyOnSuccess
        ? 'success notifications on'
        : 'success notifications off (failed runs still notify)',
    );
  }
  return Object.keys(patch).length > 0 ? patch : undefined;
};

/** `skipTaskRun` called outside a run of a task. */
export const SKIP_TASK_RUN_NO_RUN =
  'skipTaskRun only works inside a run of a recurring task; there is no current task run here.';

/** `skipTaskRun` result: what happens to the run, and what to do next. */
export const formatTaskRunSkipped = (identifier: string): string =>
  `This run of ${identifier} will be recorded as skipped when it finishes — no success notification is sent and it does not count against maxExecutions. The schedule keeps running. End your turn now with a one-line note of why there was nothing to do.`;
