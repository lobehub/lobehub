import type { PhaseTimer } from '@/server/utils/phaseTimer';

/**
 * A step whose own phases (everything but `runStep`, which waits on the LLM and
 * tools) take longer than this logs them. Their cost grows with the
 * conversation, and an inline run repeats it on one process every step.
 */
export const SLOW_STEP_PHASES_LOG_MS = 1000;

/**
 * Logs the step's phase durations when the phases outside `runStep` ran slow.
 *
 * Durations are wall-clock: an awaited I/O phase also absorbs whatever else
 * blocked the process meanwhile. `eventLoopUtilization` is the process's busy
 * share over the step; near 1 means the loop was blocked (by this step or a
 * neighbour), low means the phases were waiting on I/O.
 */
export const logSlowStepPhases = (
  operationId: string,
  stepIndex: number,
  timer: PhaseTimer,
  eventLoopUtilization: number,
): void => {
  const ownMs = timer.total() - (timer.phases.runStep ?? 0);
  if (ownMs < SLOW_STEP_PHASES_LOG_MS) return;

  console.warn(
    '[%s][%d] slow step phases: own=%dms elu=%s %s',
    operationId,
    stepIndex,
    ownMs,
    eventLoopUtilization.toFixed(2),
    timer.format(),
  );
};
