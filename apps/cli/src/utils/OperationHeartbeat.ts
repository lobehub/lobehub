import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';

const DEFAULT_OPERATION_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Stop renewing an operation that has produced no real agent events for this
 * long while not waiting on a human intervention or caller tool. Prevents a
 * hung CLI subprocess from keeping the inactivity watchdog and run meter open
 * indefinitely.
 */
export const DEFAULT_OPERATION_HEARTBEAT_MAX_IDLE_MS = 30 * 60_000;

interface OperationHeartbeatOptions {
  intervalMs?: number;
  /** Maximum silent time without real agent output before heartbeats pause. */
  maxIdleMs?: number;
  operationId: string;
  /** Deliver the heartbeat; it must not wait behind output the server keeps refusing. */
  send: (event: AgentStreamEvent) => void;
}

const isHeartbeatEvent = (event: AgentStreamEvent): boolean =>
  event.type === 'step_complete' &&
  (event.data as { phase?: unknown } | undefined)?.phase === 'operation_heartbeat';

/**
 * Keep a remote heterogeneous operation active while its CLI is legitimately
 * silent (for example, while a long-running shell command produces no output).
 *
 * The heartbeat rides `step_complete` with a dedicated phase because the
 * gateway worker lives outside this repository. Existing consumers already
 * ignore unknown phases, while the Redis stream write still renews the
 * gateway's inactivity watchdog.
 */
export const createOperationHeartbeat = ({
  intervalMs = DEFAULT_OPERATION_HEARTBEAT_INTERVAL_MS,
  maxIdleMs = DEFAULT_OPERATION_HEARTBEAT_MAX_IDLE_MS,
  operationId,
  send,
}: OperationHeartbeatOptions) => {
  let lastStepIndex = 0;
  let lastActivityAt = Date.now();
  let waitingForExternalResponse = false;

  const timer = setInterval(() => {
    if (!waitingForExternalResponse && Date.now() - lastActivityAt >= maxIdleMs) return;
    send({
      data: { phase: 'operation_heartbeat' },
      operationId,
      stepIndex: lastStepIndex,
      timestamp: Date.now(),
      type: 'step_complete',
    });
  }, intervalMs);
  timer.unref?.();

  return {
    observe: (event: AgentStreamEvent) => {
      if (isHeartbeatEvent(event)) return;
      lastStepIndex = Math.max(lastStepIndex, event.stepIndex);
      lastActivityAt = Date.now();
      if (event.type === 'agent_intervention_request' || event.type === 'caller_tool_request') {
        waitingForExternalResponse = true;
      } else {
        waitingForExternalResponse = false;
      }
    },
    stop: () => clearInterval(timer),
  };
};
