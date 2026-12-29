import { getAgentLoopObservation, getAgentLoopObservers, notifyObserver } from './registry';
import { currentStep } from './step';

/**
 * A heartbeat this much later than its interval is logged: the event loop was blocked long enough
 * to eat into the lock TTL, the risk of losing the step lock while the step still runs.
 */
export const HEARTBEAT_DRIFT_WARN_FACTOR = 1.5;

/**
 * A step still in the same phase after this long is logged, and again every further interval. The
 * `agent.step` line is only written when a step ends, so without this one a step that hangs leaves
 * nothing behind that says where.
 */
export const STEP_IN_FLIGHT_LOG_INTERVAL_MS = 5 * 60_000;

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
  let loggedPhaseStartedAt: number | undefined;
  let nextLogAtMs = STEP_IN_FLIGHT_LOG_INTERVAL_MS;

  const inFlightPhase = () =>
    [...getAgentLoopObservation().active].find(
      (entry) => entry.operationId === operationId && entry.stepIndex === stepIndex,
    );

  /** Where the step is right now; empty when it runs outside a phase. */
  const inFlight = () => {
    const entry = inFlightPhase();
    if (!entry) return {};
    const subMs = currentStep()?.sub;
    return {
      phase: entry.phase,
      phaseMs: Math.round(performance.now() - entry.startedAt),
      ...(subMs && Object.keys(subMs).length > 0 && { subMs: { ...subMs } }),
    };
  };

  const logLongPhase = (now: number) => {
    const entry = inFlightPhase();
    if (!entry) return;
    if (entry.startedAt !== loggedPhaseStartedAt) {
      loggedPhaseStartedAt = entry.startedAt;
      nextLogAtMs = STEP_IN_FLIGHT_LOG_INTERVAL_MS;
    }
    if (now - entry.startedAt < nextLogAtMs) return;
    nextLogAtMs += STEP_IN_FLIGHT_LOG_INTERVAL_MS;
    console.warn(
      JSON.stringify({ event: 'agent.step_in_flight', operationId, stepIndex, ...inFlight() }),
    );
  };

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
      notifyObserver(getAgentLoopObservers().heartbeat, actualMs);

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
      logLongPhase(now);
    },
    inFlight,
    refreshed(ok: boolean) {
      if (ok) return;
      const step = currentStep();
      if (step) step.heartbeat.notRefreshed += 1;
    },
  };
};
