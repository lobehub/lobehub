import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import { aiAgentService } from '@/services/aiAgent';

import type { LocalRunFeeClaim } from './localRunFee';

/** How often a running CLI says it is still going. */
export const LOCAL_RUN_HEARTBEAT_MS = 60_000;

const HEARTBEAT_TIMEOUT_MS = 10_000;

/** Never throws: an old server has no such endpoint, and measuring must not fail a run. */
const sendHeartbeat = async (claim: LocalRunFeeClaim) => {
  if (!claim.feeId) return;
  try {
    await aiAgentService.heartbeatLocalHeteroRun(
      { feeId: claim.feeId, waiting: !!claim.waiting },
      {
        signal: AbortSignal.timeout(HEARTBEAT_TIMEOUT_MS),
        workspaceId: claim.workspaceId ?? null,
      },
    );
  } catch {
    // The next heartbeat, or the settle, brings the server up to date.
  }
};

/**
 * Records that the CLI started or stopped waiting for an answer from the user,
 * which is not time the run works. Repeats of the same state send nothing.
 *
 * @returns whether the event is a question to the user or its answer
 */
export const trackLocalRunWaiting = (claim: LocalRunFeeClaim, event: AgentStreamEvent): boolean => {
  const waiting = event.type === 'agent_intervention_request';
  if (!waiting && event.type !== 'agent_intervention_response') return false;
  if (!!claim.waiting !== waiting) {
    claim.waiting = waiting;
    void sendHeartbeat(claim);
  }
  return true;
};

/** Repeats the run's sign of life; the caller clears the timer once the run settles. */
export const startLocalRunHeartbeat = (claim: LocalRunFeeClaim) =>
  setInterval(() => void sendHeartbeat(claim), LOCAL_RUN_HEARTBEAT_MS);
