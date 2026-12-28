import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';

import type { AgentOperationModel } from '@/database/models/agentOperation';
import { endRunMeter, signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';
import {
  endExternalRunSlot,
  signalExternalRunSlot,
} from '@/server/services/agentRuntime/runSlotReport';
import { redisService } from '@/server/services/redis';

import {
  batchWaitsForExternalResponse,
  HETERO_HEARTBEAT_MAX_IDLE_MS,
  isPureHeartbeatBatch,
} from './runMeterSignal';

type SignalParams = Parameters<typeof signalRunMeter>[0];
type EndParams = Parameters<typeof endRunMeter>[0];
type Workspace = { workspaceId?: string | null };

/**
 * Tracks real (non-heartbeat) activity for a heterogeneous run and returns
 * `true` when a pure-heartbeat batch has exceeded the idle cap (so the caller
 * should skip lease and meter renewal and let `inactivity_watchdog` reap it).
 */
export const shouldIgnoreIdleHeteroHeartbeat = async (
  operationId: string,
  events: AgentStreamEvent[],
  now = Date.now(),
): Promise<boolean> => {
  if (isPureHeartbeatBatch(events)) {
    const activity = await redisService.heteroActivity.get(operationId);
    if (!activity) {
      void redisService.heteroActivity.recordActivity(operationId, { at: now, waiting: false });
      return false;
    }
    return !activity.waiting && now - activity.lastRealEventAt >= HETERO_HEARTBEAT_MAX_IDLE_MS;
  }

  if (events.length > 0) {
    void redisService.heteroActivity.recordActivity(operationId, {
      at: now,
      waiting: batchWaitsForExternalResponse(events),
    });
  }
  return false;
};

/**
 * Passes on what an external agent's events say about its run: working or
 * waiting. Moves both its measured time and its concurrency slot. Never throws.
 */
export const signalHeteroRun = async (
  { workspaceId, ...signal }: SignalParams & Workspace,
  operations: Pick<AgentOperationModel, 'findById'>,
): Promise<void> => {
  await Promise.all([
    signalRunMeter(signal),
    signalExternalRunSlot({
      ...signal,
      readParentOperationId: async () =>
        (await operations.findById(signal.operationId))?.parentOperationId,
      workspaceId,
    }),
  ]);
};

/** Settles a run that ended without its completion lifecycle. Never throws. */
export const endHeteroRun = async ({ workspaceId, ...end }: EndParams & Workspace) => {
  await Promise.all([
    endRunMeter(end),
    endExternalRunSlot({ operationId: end.operationId, userId: end.userId, workspaceId }),
    redisService.heteroActivity.clear(end.operationId),
  ]);
};
