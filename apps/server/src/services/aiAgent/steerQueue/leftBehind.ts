import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import { isRunAlive, type LiveRunContext } from './liveRuns';

/**
 * The other runs on the surface that ended and left follow-ups behind, such as
 * a stopped one. Each is checked by itself, so a run that starts meanwhile (and
 * the follow-ups queued behind it) is never mistaken for an ended one.
 */
export const readEndedRuns = async (
  ctx: LiveRunContext,
  scope: SteerQueueScope,
  operationId: string,
): Promise<{ ended: string[]; total: number }> => {
  const { operationIds, total } = await redisService.steerQueue.boundOperations(scope);
  const ended: string[] = [];
  for (const id of operationIds)
    if (id !== operationId && !(await isRunAlive(ctx, scope.userId, id))) ended.push(id);
  return { ended, total };
};
