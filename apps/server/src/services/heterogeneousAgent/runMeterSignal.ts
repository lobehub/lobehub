import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import type { AgentRunMeterState } from '@/business/server/agent-run/runMeter';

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
        alive ||= (event.data as { phase?: string } | undefined)?.phase === 'operation_heartbeat';
        break;
      }
    }
  }

  if (state) return { state };
  return alive ? {} : undefined;
};
