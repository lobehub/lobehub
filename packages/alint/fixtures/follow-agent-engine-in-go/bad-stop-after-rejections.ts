// @ts-nocheck — alint calibration fixture, not production code.
import type { AgentState } from '@lobechat/agent-runtime';

/** What a running turn does after the user rejected a tool call. */
export const afterRejection = (state: AgentState, toolCallId: string) => {
  const rejected = [...state.rejectedToolCalls, toolCallId];

  // alint-expect
  if (rejected.length >= 3) return { reason: 'too_many_rejections', type: 'finish' };

  return { rejected, type: 'call_llm' };
};
