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
      { feeId: claim.feeId, waiting: !!claim.waitingFor?.size },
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
 * which is not time the run works. Only a change is sent.
 *
 * A question is over once it is answered, or once its tool returns: a CLI can
 * give one up without a response.
 */
export const trackLocalRunWaiting = (claim: LocalRunFeeClaim, event: AgentStreamEvent): void => {
  const asks = event.type === 'agent_intervention_request';
  const answers = event.type === 'agent_intervention_response';
  if (!asks && !answers && event.type !== 'tool_result') return;

  const { toolCallId } = event.data as { toolCallId: string };
  const waitingFor = (claim.waitingFor ??= new Set());
  const wasWaiting = waitingFor.size > 0;
  if (asks) waitingFor.add(toolCallId);
  else waitingFor.delete(toolCallId);
  if (waitingFor.size > 0 !== wasWaiting) void sendHeartbeat(claim);
};

/**
 * Repeats the run's sign of life; the caller clears the timer once the run
 * settles. A question asked before the run had its id is reported right away.
 */
export const startLocalRunHeartbeat = (claim: LocalRunFeeClaim) => {
  if (claim.waitingFor?.size) void sendHeartbeat(claim);
  return setInterval(() => void sendHeartbeat(claim), LOCAL_RUN_HEARTBEAT_MS);
};
