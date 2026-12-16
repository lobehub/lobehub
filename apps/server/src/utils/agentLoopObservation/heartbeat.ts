import { getAgentLoopObservation, notifyObserver } from './registry';
import { currentStep } from './step';

/**
 * A heartbeat this much later than its interval is logged: the event loop was blocked long enough
 * to eat into the lock TTL, the risk of losing the step lock while the step still runs.
 */
export const HEARTBEAT_DRIFT_WARN_FACTOR = 1.5;

/**
 * Watches the actual interval between the ticks of a step lock heartbeat. Create it where the
 * heartbeat starts, call `beat()` first thing in each tick and `refreshed(ok)` when the refresh
 * answers. Ticks report into the step the heartbeat started in, if any.
 */
export const createHeartbeatWatch = ({
  intervalMs,
  lockTtlMs,
  operationId,
  stepIndex,
}: {
  intervalMs: number;
  lockTtlMs: number;
  operationId: string;
  stepIndex: number;
}) => {
  let last = performance.now();

  return {
    beat() {
      const now = performance.now();
      const actualMs = now - last;
      last = now;

      const step = currentStep();
      if (step) {
        step.heartbeat.beats += 1;
        step.heartbeat.maxIntervalMs = Math.max(step.heartbeat.maxIntervalMs, Math.round(actualMs));
      }
      notifyObserver(getAgentLoopObservation().observers.heartbeat, actualMs);

      if (actualMs >= intervalMs * HEARTBEAT_DRIFT_WARN_FACTOR) {
        console.warn(
          JSON.stringify({
            event: 'agent.step_lock_heartbeat_late',
            expectedMs: intervalMs,
            intervalMs: Math.round(actualMs),
            lockTtlMs,
            operationId,
            stepIndex,
          }),
        );
      }
    },
    refreshed(ok: boolean) {
      if (ok) return;
      const step = currentStep();
      if (step) step.heartbeat.notRefreshed += 1;
    },
  };
};
