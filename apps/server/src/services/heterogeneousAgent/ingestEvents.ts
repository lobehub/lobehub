import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

/** What the main agent was saying is complete: it called a tool, or went on to its next step. */
export const endsSpokenText = ({ data, type }: AgentStreamEvent) =>
  type === 'stream_chunk'
    ? data?.chunkType === 'tools_calling' && !data.subagent
    : type === 'stream_start' && !!data?.newStep;

export const isInterventionEvent = (event: AgentStreamEvent) =>
  event.type === 'agent_intervention_request' || event.type === 'agent_intervention_response';

/**
 * A producer's clean `agent_runtime_end` must stay off the stream: heteroFinish
 * publishes the run's end after clearing the topic's running marker, and an
 * earlier end lets a client reconnect on that marker and complete the run twice.
 * A stop stays published because a CLI that exits 0 reports it to heteroFinish
 * as `success`, so this event is the only signal that the user stopped the run.
 */
export const isCleanRuntimeEnd = (event: AgentStreamEvent): boolean => {
  if (event.type !== 'agent_runtime_end') return false;

  const reason = (event.data as { reason?: string } | undefined)?.reason;
  return !reason || reason === 'success' || reason === 'complete';
};
