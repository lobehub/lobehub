import type { AgentOperationModel } from '@/database/models/agentOperation';
import { endRunMeter, signalRunMeter } from '@/server/services/agentRuntime/runMeterReport';
import {
  endExternalRunSlot,
  signalExternalRunSlot,
} from '@/server/services/agentRuntime/runSlotReport';

type SignalParams = Parameters<typeof signalRunMeter>[0];
type EndParams = Parameters<typeof endRunMeter>[0];
type Workspace = { workspaceId?: string | null };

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
  ]);
};
