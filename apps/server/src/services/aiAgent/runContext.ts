import type { AgentState } from '@lobechat/agent-runtime';
import { RequestTrigger, type RuntimeAdditionalContextFragment } from '@lobechat/types';

import { redisService } from '@/server/services/redis';

/**
 * Only API runs can be handed a context: a run started with one, or the
 * continuation of one (resolving an intervention starts a new run, which may
 * inherit it from the run it continues). Other runs never pay the read.
 */
export const mayHaveRunContext = ({
  additionalContexts,
  origin,
}: Pick<AgentState, 'additionalContexts' | 'origin'>) =>
  additionalContexts !== undefined ||
  origin?.trigger === RequestTrigger.Api ||
  origin?.continuation !== undefined;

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
