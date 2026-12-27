import { settleAgentRunFee } from '@/business/server/agent-run/runFee';

import { type AgentRunSlotOwner, releaseAgentRunSlot } from './runSlots';

/** Terminal hooks and the watchdog must return the same lease and settle the same hold. */
export async function settleRunResources(
  owner: AgentRunSlotOwner,
  operationId: string,
  reason: string,
  durationMs?: number,
) {
  // A failed release must not strand a hold or suppress the completion hooks.
  try {
    await releaseAgentRunSlot(owner, operationId);
  } catch (error) {
    console.error('[settleRunResources] releaseAgentRunSlot failed', { error, operationId });
  }

  // Even when no fee was held, deployments may have other terminal cleanup in this hook.
  try {
    await settleAgentRunFee({
      durationMs,
      operationId,
      reason,
      userId: owner.userId,
      ...(owner.workspaceId && { workspaceId: owner.workspaceId }),
    });
  } catch (error) {
    console.error('[settleRunResources] settleAgentRunFee failed', { error, operationId });
  }
}
