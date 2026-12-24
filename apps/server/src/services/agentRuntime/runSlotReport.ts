import { releaseAgentRunSlot, renewAgentRunSlot } from '@/business/server/agent-run/runConcurrency';
import type { AgentRunMeterState } from '@/business/server/agent-run/runMeter';

export interface ExternalRunSlotSignal {
  operationId: string;
  /** The run whose slot this one rides, read only when it holds none of its own. */
  readParentOperationId?: () => Promise<string | null | undefined>;
  /** What the run is doing; omitted when the signal only says it is alive. */
  state?: AgentRunMeterState;
  userId: string;
  workspaceId?: string | null;
}

/**
 * Keeps the concurrency slot of an external agent's run (Claude Code, Codex, …)
 * while it reports, and gives the slot up while the run waits for an answer.
 * These runs execute no steps here, so their own reports stand in for the step
 * lease. Only a Workspace's cap counts them. Never throws.
 */
export const signalExternalRunSlot = async ({
  operationId,
  readParentOperationId,
  state,
  userId,
  workspaceId,
}: ExternalRunSlotSignal): Promise<void> => {
  if (!workspaceId) return;
  const owner = { userId, workspaceId };
  try {
    const held = await renewAgentRunSlot(owner, operationId, {
      parked: state === undefined ? undefined : state === 'waiting',
    });
    if (held || !readParentOperationId) return;
    // A sub-agent keeps its parent's slot: the parent is parked and reports nothing.
    const parentOperationId = await readParentOperationId();
    if (parentOperationId) await renewAgentRunSlot(owner, parentOperationId);
  } catch (error) {
    console.error('[runSlot] signal failed', { error, operationId });
  }
};

/** Frees the slot of an external agent's run that ended outside the run's completion. */
export const endExternalRunSlot = async ({
  operationId,
  userId,
  workspaceId,
}: Pick<ExternalRunSlotSignal, 'operationId' | 'userId' | 'workspaceId'>): Promise<void> => {
  if (!workspaceId) return;
  try {
    await releaseAgentRunSlot({ userId, workspaceId }, operationId);
  } catch (error) {
    console.error('[runSlot] release failed', { error, operationId });
  }
};
