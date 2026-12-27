import type { AgentState } from '@lobechat/agent-runtime';
import type { RuntimeAdditionalContextFragment } from '@lobechat/types';

import { redisService } from '@/server/services/redis';

/**
 * The caller context a run reads now: its own latest replacement, else — for a
 * continuation the durable intervention path created, which starts without one
 * — the context of the run it continues, else what it started with.
 */
export const readRunAdditionalContexts = async (
  operationId: string,
  state: Pick<AgentState, 'additionalContexts' | 'origin'> | null | undefined,
): Promise<RuntimeAdditionalContextFragment[] | undefined> => {
  const own = await redisService.agentRunContext.get(operationId);
  if (own) return own;
  const sourceOperationId = state?.origin?.continuation?.sourceOperationId;
  if (sourceOperationId && sourceOperationId !== operationId) {
    const inherited = await redisService.agentRunContext.get(sourceOperationId);
    if (inherited) return inherited;
  }
  return state?.additionalContexts;
};
