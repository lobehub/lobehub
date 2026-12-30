import debug from 'debug';

import { redisService } from '@/server/services/redis';
import type { SteerQueueScope } from '@/server/services/redis/steerQueue';

import type { FollowUpQueueContext } from './followUps';
import type { HeteroSteerDelivery } from './hetero';
import { sendHeteroControl } from './heteroControl';
import { findOwnLiveRuns } from './liveRuns';

const log = debug('lobe-server:steer-queue:hetero-cancel');

export const HETERO_CANCEL_STEER_COMMAND = 'cancel_steer';

// Covers the `lh` handler's 5 s wait on Claude Code plus a steer poll interval.
export const HETERO_CANCEL_STEER_TIMEOUT_MS = 10_000;

const findDelivery = async (
  ctx: Pick<FollowUpQueueContext, 'db' | 'workspaceId'>,
  scope: SteerQueueScope,
  entryId: string,
) => {
  for (const operationId of await findOwnLiveRuns(ctx, scope)) {
    const held =
      await redisService.steerQueue.listHeteroDeliveries<HeteroSteerDelivery>(operationId);
    for (const [messageId, delivery] of Object.entries(held)) {
      if ((delivery.entryIds ?? [delivery.entryId]).includes(entryId))
        return { messageId, operationId };
    }
  }
};

export const cancelHeteroDelivery = async (
  ctx: Pick<FollowUpQueueContext, 'db' | 'workspaceId'>,
  scope: SteerQueueScope,
  entryId: string,
): Promise<boolean> => {
  const found = await findDelivery(ctx, scope, entryId);
  if (!found) return false;
  const { messageId, operationId } = found;

  const { state } = await sendHeteroControl(
    operationId,
    HETERO_CANCEL_STEER_COMMAND,
    { messageId },
    { timeoutMs: HETERO_CANCEL_STEER_TIMEOUT_MS },
  );
  // The whole merged delivery is dropped; the other follow-ups in it go back to the queue.
  const cancelled =
    state?.status === 'ok' && (state.data as { cancelled?: unknown } | undefined)?.cancelled;
  if (cancelled !== true) {
    log('[%s] %s stays with the agent: %o', operationId, messageId, state);
    return false;
  }

  // Read again: a lease that lapsed meanwhile rebinds the delivery to a new batch.
  const held = await redisService.steerQueue.listHeteroDeliveries<HeteroSteerDelivery>(operationId);
  const delivery = held[messageId];
  if (delivery) {
    const others = (delivery.entryIds ?? [delivery.entryId]).filter((id) => id !== entryId);
    // A partial settle keeps the rest of the batch in flight, so the withdrawn
    // entry is acknowledged by a second, full settle.
    if (others.length > 0)
      await redisService.steerQueue.settle(delivery.scope, delivery.drainId, others);
    await redisService.steerQueue.settle(delivery.scope, delivery.drainId);
    await redisService.steerQueue.removeHeteroDelivery(operationId, messageId);
  }
  log('[%s] took back %s (%s)', operationId, entryId, messageId);
  return true;
};
