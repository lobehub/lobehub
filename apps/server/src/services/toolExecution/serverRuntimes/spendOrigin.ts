import { RequestTrigger, shareSpendOrigin, type SpendOrigin } from '@lobechat/types';

import { type ToolExecutionContext } from '../types';

type SpendOriginContext = Pick<ToolExecutionContext, 'agentShareVisitor' | 'billingAgentId'>;

/**
 * Spend attribution for billed work a tool triggers (image / video
 * generation, memory embeddings, multimodal analysis), matching what the
 * run's LLM calls carry:
 *
 * - A share run follows the same funding scope as the model call. Never spread
 *   `context.agentShareVisitor`, which also carries the run's tool/memory
 *   permissions.
 * - Any other agent run carries its root agent, so the spend counts toward the
 *   same agent as the run's LLM calls.
 */
export const buildToolSpendOrigin = (context: SpendOriginContext): SpendOrigin | undefined => {
  if (context.agentShareVisitor) {
    return {
      ...shareSpendOrigin(context.agentShareVisitor),
      trigger: RequestTrigger.AgentShare,
    };
  }

  return context.billingAgentId ? { billingAgentId: context.billingAgentId } : undefined;
};
