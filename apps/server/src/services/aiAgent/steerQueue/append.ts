import debug from 'debug';

import { isTurn } from '@/server/services/agentLoop/turn/identity';
import { redisService } from '@/server/services/redis';
import {
  type SteerQueueScope,
  SteerQueueWriteUnknownError,
} from '@/server/services/redis/steerQueue';

import type { QueuedFollowUp } from './index';
import { isRunAlive, type LiveRunContext } from './liveRuns';

const log = debug('lobe-server:steer-queue');

/** Internal senders have already authorized a specific run. Retry an
 * ambiguous write with the same id, never as an independent user turn. */
export async function appendBoundFollowUp(
  ctx: LiveRunContext & { userId: string },
  operationId: string,
  { entry, scope }: { entry: QueuedFollowUp; scope: SteerQueueScope },
  pastLastRead = async () => !(await isRunAlive(ctx, ctx.userId, operationId)),
): Promise<'ended' | 'full' | 'queued' | 'unavailable' | 'unknown'> {
  if (isTurn(operationId)) {
    const { turnFollowUps } = await import('@/server/services/agentLoop/turn/followUps');
    const outcome =
      (await turnFollowUps(ctx.db)?.queue(operationId, entry, scope)) ?? 'unavailable';
    if (outcome !== 'queued' || (await isRunAlive(ctx, ctx.userId, operationId))) return outcome;
    // It may have come to the queue after the turn let go of it.
    return (await redisService.steerQueue.remove(scope, entry.id)) ? 'ended' : 'queued';
  }
  const appendOnce = () =>
    redisService.steerQueue.append(scope, entry, operationId).catch((error) => {
      if (!(error instanceof SteerQueueWriteUnknownError)) throw error;
      return 'unknown' as const;
    });
  let length = await appendOnce();
  const uncertain = length === 'unknown';
  if (uncertain) length = await appendOnce();
  if (length === 'unknown' || length === 'full') return length;
  if (length === 'taken') return 'queued';
  if (length === undefined || length === 'notStored')
    return uncertain && length === undefined ? 'unknown' : 'unavailable';
  try {
    if ((await pastLastRead()) && (await redisService.steerQueue.remove(scope, entry.id)))
      return 'ended';
  } catch (error) {
    log('[%s] Checking the queue after append failed: %O', operationId, error);
    return 'unknown';
  }
  return 'queued';
}
