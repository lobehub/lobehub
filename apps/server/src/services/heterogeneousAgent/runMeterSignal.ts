import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import type { AgentRunMeterState } from '@/business/server/agent-run/runMeter';

/**
 * Maximum time a heterogeneous run may stay alive on pure `operation_heartbeat`
 * batches alone (without real agent events or an open human/caller-tool wait).
 * Mirrors `DEFAULT_OPERATION_HEARTBEAT_MAX_IDLE_MS` in the CLI so older CLI /
 * Desktop builds cannot hold the lease and run meter open indefinitely.
 */
export const HETERO_HEARTBEAT_MAX_IDLE_MS = 30 * 60_000;

export const isOperationHeartbeatEvent = (event: AgentStreamEvent): boolean =>
  event.type === 'step_complete' &&
  (event.data as { phase?: unknown } | undefined)?.phase === 'operation_heartbeat';

export const isPureHeartbeatBatch = (events: AgentStreamEvent[]): boolean =>
  events.length > 0 && events.every(isOperationHeartbeatEvent);

/**
 * Whether the last non-heartbeat event in a batch leaves the run explicitly
 * waiting on an external response (human approval/question or API caller tool).
 */
export const batchWaitsForExternalResponse = (events: AgentStreamEvent[]): boolean => {
  let waiting = false;
  for (const event of events) {
    if (isOperationHeartbeatEvent(event)) continue;
    waiting = event.type === 'agent_intervention_request' || event.type === 'caller_tool_request';
  }
  return waiting;
};

/**
 * What a batch of an external agent's events says about its run's time, or
 * `undefined` for a batch that says nothing new.
 *
 * The producer sends many batches a second while it prints, so only the events
 * that matter report: a turn starting, a question to the user and its answer,
 * and the producer's own 30-second heartbeat. The heartbeat also beats while a
 * question is open, so it carries no state. The last event that sets a state wins.
 */
export const resolveRunMeterSignal = (
  events: AgentStreamEvent[],
): { state?: AgentRunMeterState } | undefined => {
  let state: AgentRunMeterState | undefined;
  let alive = false;

  for (const event of events) {
    switch (event.type) {
      case 'agent_intervention_request': {
        state = 'waiting';
        break;
      }
      case 'agent_intervention_response':
      case 'stream_start': {
        state = 'working';
        break;
      }
      case 'step_complete': {
        alive ||= isOperationHeartbeatEvent(event);
        break;
      }
    }
  }

  if (state) return { state };
  return alive ? {} : undefined;
};
