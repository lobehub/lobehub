import debug from 'debug';

import { redisService } from '@/server/services/redis';
import {
  type SteerQueueScope,
  SteerQueueWriteUnknownError,
} from '@/server/services/redis/steerQueue';

import type { QueuedFollowUp } from './index';
import { isRunAlive, type LiveRunContext } from './liveRuns';

const log = debug('lobe-server:steer-queue');

export async function notifyBoundFollowUp(
  ctx: LiveRunContext,
  operationId: string,
  entry: Pick<QueuedFollowUp, 'id' | 'userId' | 'followUpMode'>,
) {
  if (!operationId.startsWith('op_go_')) return;
  try {
    const { notifyFollowUp } = await import('@/server/services/agentLoop/inbox');
    return await notifyFollowUp(
      ctx.db,
      operationId,
      entry.id,
      entry.userId,
      entry.followUpMode ?? 'steer',
    );
  } catch (error) {
    // Acceptance is the queue write. The normal completion check will find
    // it even if the worker is unreachable or has already sealed this turn.
    log('[%s] Notification for %s failed: %O', operationId, entry.id, error);
  }
}

/** Internal senders have already authorized a specific run. Retry an
 * ambiguous write with the same id, never as an independent user turn. */
export async function appendBoundFollowUp(
  ctx: LiveRunContext & { userId: string },
  operationId: string,
  { entry, scope }: { entry: QueuedFollowUp; scope: SteerQueueScope },
  pastLastRead = async () => !(await isRunAlive(ctx, ctx.userId, operationId)),
): Promise<'ended' | 'full' | 'queued' | 'unavailable' | 'unknown'> {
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
  const notice = await notifyBoundFollowUp(ctx, operationId, entry);
  try {
    if (
      (notice === 'sealed' || (await pastLastRead())) &&
      (await redisService.steerQueue.remove(scope, entry.id))
    )
      return 'ended';
  } catch (error) {
    log('[%s] Checking the queue after append failed: %O', operationId, error);
    return 'unknown';
  }
  return 'queued';
}
