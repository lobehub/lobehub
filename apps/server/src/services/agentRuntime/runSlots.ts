import type { AcquireAgentRunSlotResult } from '@/business/server/agent-run/runConcurrency';
import * as personal from '@/business/server/agent-run/runConcurrency';
import type { RenewWorkspaceAgentRunSlotOptions } from '@/business/server/agent-run/workspaceRunConcurrency';
import * as workspace from '@/business/server/agent-run/workspaceRunConcurrency';

/**
 * Whose cap a run counts toward: the Workspace it runs in, shared by every
 * member, else the user's personal one. A run's slot is taken, renewed and
 * released under the same owner.
 */
export interface AgentRunSlotOwner {
  userId: string;
  workspaceId?: string | null;
}

export interface AcquireRunSlotParams {
  /** `false` counts a continuation of a run without refusing it. */
  enforce: boolean;
  holderId: string;
  owner: AgentRunSlotOwner;
}

export const acquireAgentRunSlot = ({
  enforce,
  holderId,
  owner: { userId, workspaceId },
}: AcquireRunSlotParams): Promise<AcquireAgentRunSlotResult> =>
  workspaceId
    ? workspace.acquireWorkspaceAgentRunSlot({ enforce, holderId, userId, workspaceId })
    : personal.acquireAgentRunSlot({ enforce, holderId, userId });

export const rebindAgentRunSlot = (
  { userId, workspaceId }: AgentRunSlotOwner,
  fromHolderId: string,
  toHolderId: string,
): Promise<void> =>
  workspaceId
    ? workspace.rebindWorkspaceAgentRunSlot(workspaceId, fromHolderId, toHolderId)
    : personal.rebindAgentRunSlot(userId, fromHolderId, toHolderId);

/** @returns `false` for a Workspace run that holds no slot */
export const renewAgentRunSlot = async (
  { userId, workspaceId }: AgentRunSlotOwner,
  holderId: string,
  options?: RenewWorkspaceAgentRunSlotOptions,
): Promise<boolean> => {
  if (workspaceId) return workspace.renewWorkspaceAgentRunSlot(workspaceId, holderId, options);
  await personal.renewAgentRunSlot(userId, holderId);
  return true;
};

export const releaseAgentRunSlot = (
  { userId, workspaceId }: AgentRunSlotOwner,
  holderId: string,
): Promise<void> =>
  workspaceId
    ? workspace.releaseWorkspaceAgentRunSlot(workspaceId, holderId)
    : personal.releaseAgentRunSlot(userId, holderId);
