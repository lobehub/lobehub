import { isGoOperation } from '@lobechat/const/operationId';
import { and, inArray } from 'drizzle-orm';

import type { AcquireAgentRunSlotResult } from '@/business/server/agent-run/runConcurrency';
import * as personal from '@/business/server/agent-run/runConcurrency';
import type { RenewWorkspaceAgentRunSlotOptions } from '@/business/server/agent-run/workspaceRunConcurrency';
import * as workspace from '@/business/server/agent-run/workspaceRunConcurrency';
import { getServerDB } from '@/database/core/db-adaptor';
import { agentOperations } from '@/database/schemas';
import { readGoAgentRuntimeDeployment } from '@/server/modules/GoAgentRuntime/configuration';
import { redisService } from '@/server/services/redis';

import { notifyNextRunSlotWaiter } from './runSlotWake';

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
  /** When the caller started waiting; earlier waiters take freed slots first. */
  waitingSince?: Date;
}

const take = ({
  enforce,
  holderId,
  owner: { userId, workspaceId },
  waitingSince,
}: AcquireRunSlotParams): Promise<AcquireAgentRunSlotResult> =>
  workspaceId
    ? workspace.acquireWorkspaceAgentRunSlot({
        enforce,
        holderId,
        userId,
        waitingSince,
        workspaceId,
      })
    : personal.acquireAgentRunSlot({ enforce, holderId, userId, waitingSince });

/**
 * Frees the slots of Go turns that need them no longer. Go stores the end of a
 * turn, or its question to the user, before this server hears of it and frees
 * the slot. A turn without a row is about to be stored.
 *
 * @returns whether it freed any
 */
const releaseSettledTurns = async (owner: AgentRunSlotOwner): Promise<boolean> => {
  if (!readGoAgentRuntimeDeployment()) return false;
  const { userId, workspaceId } = owner;
  const holders = await redisService.agentRunSlots.holders(workspaceId ? { workspaceId } : userId);
  const turns = holders.filter(isGoOperation);
  if (!turns.length) return false;
  const db = await getServerDB();
  const settled = await db
    .select({ id: agentOperations.id })
    .from(agentOperations)
    .where(
      and(
        inArray(agentOperations.id, turns),
        inArray(agentOperations.status, [
          'abandoned',
          'done',
          'error',
          'interrupted',
          'waiting_for_human',
        ]),
      ),
    );
  await Promise.all(settled.map(({ id }) => releaseAgentRunSlot(owner, id)));
  return settled.length > 0;
};

export const acquireAgentRunSlot = async (
  params: AcquireRunSlotParams,
): Promise<AcquireAgentRunSlotResult> => {
  const result = await take(params);
  if (result.acquired) return result;
  const freed = await releaseSettledTurns(params.owner).catch((error) => {
    console.error('[runSlot] could not check who holds the slots', error);
    return false;
  });
  return freed ? take(params) : result;
};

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
  owner: AgentRunSlotOwner,
  holderId: string,
  options?: RenewWorkspaceAgentRunSlotOptions,
): Promise<boolean> => {
  const { userId, workspaceId } = owner;
  if (workspaceId) {
    const held = await workspace.renewWorkspaceAgentRunSlot(workspaceId, holderId, options);
    if (held && options?.parked === true) await notifyNextRunSlotWaiter(owner);
    return held;
  }
  await personal.renewAgentRunSlot(userId, holderId);
  return true;
};

export const releaseAgentRunSlot = async (
  owner: AgentRunSlotOwner,
  holderId: string,
): Promise<void> => {
  const { userId, workspaceId } = owner;
  if (workspaceId) await workspace.releaseWorkspaceAgentRunSlot(workspaceId, holderId);
  else await personal.releaseAgentRunSlot(userId, holderId);
  await notifyNextRunSlotWaiter(owner);
};

export const registerRunSlotWaiter = (
  { userId, workspaceId }: AgentRunSlotOwner,
  holderId: string,
  since: Date,
) =>
  redisService.agentRunSlots.registerWaiter(
    workspaceId ? { workspaceId } : userId,
    holderId,
    since,
  );

export const cancelRunSlotWaiter = ({ userId, workspaceId }: AgentRunSlotOwner, holderId: string) =>
  redisService.agentRunSlots.cancelWaiter(workspaceId ? { workspaceId } : userId, holderId);
