import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { ChatErrorType, RequestTrigger } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';

import type { AgentConfigWithId } from '@/server/services/agent';
import { isForegroundOperationTrigger } from '@/server/services/agentRuntime/foregroundOperation';
import {
  acquireAgentRunSlot,
  type AgentRunSlotOwner,
  rebindAgentRunSlot,
  releaseAgentRunSlot,
} from '@/server/services/agentRuntime/runSlots';

import type { InternalExecAgentParams } from '../types';

/**
 * How a run counts toward its concurrent-run cap: the Workspace's, shared by
 * every member, else the user's own.
 *
 * - `exempt`: takes no slot. A sub-agent or group member rides its root's
 *   slot; share-funded and background runs are capped elsewhere or must not
 *   fail; the personal cap leaves out external agents (Claude Code, Codex, …),
 *   while a Workspace's counts them.
 * - `counted`: takes a slot without being refused — it continues a run the
 *   user already started (an approval or tool-result resume, a queued
 *   follow-up, a regeneration), or no composer is there to tell. A task's run
 *   that brings a slot keeps it: the task runner already waited for a free one.
 * - `enforced`: a fresh composer send, refused once the cap is reached.
 */
export type RunSlotPolicy = 'counted' | 'enforced' | 'exempt';

export const resolveRunSlotPolicy = (
  params: InternalExecAgentParams,
  { agentConfig, workspaceId }: { agentConfig: AgentConfigWithId; workspaceId?: string | null },
): RunSlotPolicy => {
  const { appContext } = params;
  const visitorStart = !!params.shareGate?.visitorScope;
  if (params.shareGate && !visitorStart) return 'exempt';
  if (
    params.parentOperationId ||
    appContext?.isSubAgent ||
    appContext?.orchestrationRole === 'member'
  )
    return 'exempt';
  if (params.trigger === RequestTrigger.Task && params.runSlotHolderId) return 'counted';
  // A visitor's send comes through a dispatcher, not the interactive composer.
  if (!visitorStart && !isForegroundOperationTrigger(params.trigger)) return 'exempt';
  if (
    !workspaceId &&
    (agentConfig.agencyConfig?.heterogeneousProvider?.type ||
      isHeterogeneousAgentModelId(agentConfig.model))
  )
    return 'exempt';

  const continuesRun =
    !!params.resume ||
    !!params.resumeApproval ||
    !!params.resumeApprovals?.length ||
    !!params.resumeToolResult ||
    !!params.parentMessageId ||
    !!params.approvalResolutionRequestId ||
    !!params.steer;
  return (params.interactiveStart || visitorStart) && !continuesRun ? 'enforced' : 'counted';
};

/**
 * The slot one `execAgentTurn` call holds. It is taken before the turn writes
 * any row, under a provisional id because the operation id is minted later,
 * and moved to that id once it exists. Until the operation starts, the caller
 * releases it on every exit; afterwards the run's completion releases it.
 */
export interface RunSlotClaim {
  /** Set once the started operation owns the slot. */
  handedOff?: boolean;
  holderId?: string;
  owner?: AgentRunSlotOwner;
}

/**
 * Takes the run's slot, or throws `TOO_MANY_REQUESTS` before the turn writes
 * anything, so the refused message stays in the composer.
 *
 * @param heldBy the holder of a slot the caller already took for this run,
 *   which the run then keeps instead of taking another
 */
export const claimRunSlot = async (
  claim: RunSlotClaim,
  { heldBy, owner, policy }: { heldBy?: string; owner: AgentRunSlotOwner; policy: RunSlotPolicy },
): Promise<void> => {
  if (policy === 'exempt') return;

  const holderId = heldBy ?? `pending_${nanoid()}`;
  const result = await acquireAgentRunSlot({
    enforce: policy === 'enforced',
    holderId,
    owner,
  });
  if (!result.acquired) {
    throw new TRPCError({
      code: 'TOO_MANY_REQUESTS',
      message: ChatErrorType.AgentConcurrencyLimitExceeded,
    });
  }
  claim.holderId = holderId;
  claim.owner = owner;
};

/** Moves the claimed slot to the operation that will hold it for the rest of the run. */
export const bindRunSlot = async (claim: RunSlotClaim, operationId: string) => {
  if (!claim.holderId || !claim.owner || claim.holderId === operationId) return;
  await rebindAgentRunSlot(claim.owner, claim.holderId, operationId);
  claim.holderId = operationId;
};

/** Frees a slot whose operation never started. */
export const releaseUnstartedRunSlot = async (claim: RunSlotClaim) => {
  if (!claim.holderId || !claim.owner || claim.handedOff) return;
  await releaseAgentRunSlot(claim.owner, claim.holderId);
};
