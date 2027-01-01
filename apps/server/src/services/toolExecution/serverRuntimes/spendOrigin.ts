import { RequestTrigger, shareSpendOrigin, type SpendOrigin } from '@lobechat/types';

import { type ToolExecutionContext } from '../types';

type SpendOriginContext = Pick<
  ToolExecutionContext,
  'agentShareVisitor' | 'billingAgentId' | 'operationId'
>;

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
 *
 * Both also carry the run's `operationId`, so the charge of an image, video or
 * music generation can be added back to the Work the run delivered: the
 * operation's own cost only covers its model calls.
 */
export const buildToolSpendOrigin = (context: SpendOriginContext): SpendOrigin | undefined => {
  const operation = context.operationId ? { operationId: context.operationId } : {};

  if (context.agentShareVisitor) {
    return {
      ...shareSpendOrigin(context.agentShareVisitor),
      ...operation,
      trigger: RequestTrigger.AgentShare,
    };
  }

  if (context.billingAgentId) return { billingAgentId: context.billingAgentId, ...operation };
  return context.operationId ? operation : undefined;
};
