import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { ChatErrorType, type TaskItem } from '@lobechat/types';
import { nanoid } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';

import { acquireTaskRunSlot } from '@/business/server/agent-run/taskRunConcurrency';
import type { AgentModel } from '@/database/models/agent';
import {
  type AgentRunSlotOwner,
  releaseAgentRunSlot,
} from '@/server/services/agentRuntime/runSlots';

/** Every concurrent-run slot is taken: the run did not start and nothing of it was written. */
export class TaskRunSlotUnavailableError extends TRPCError {
  /** The task as this start read it, for a caller that leaves the run waiting on it. */
  readonly task?: TaskItem;
  /** Another run of the task is live or starting, so this one cannot wait on it. */
  readonly taskBusy: boolean;

  constructor(task?: TaskItem, taskBusy = false) {
    super({
      code: 'TOO_MANY_REQUESTS',
      message: ChatErrorType.AgentConcurrencyLimitExceeded,
    });
    this.task = task;
    this.taskBusy = taskBusy;
  }
}

/** An external agent (Claude Code, Codex, …), which the personal cap leaves out. */
const runsExternally = async (agentModel: AgentModel, agentRef: string): Promise<boolean> => {
  const [agencyConfig, modelConfig] = await Promise.all([
    agentModel.getAgentAgencyConfig(agentRef),
    agentModel.getAgentModelConfig(agentRef),
  ]);
  return (
    !!agencyConfig?.heterogeneousProvider?.type || isHeterogeneousAgentModelId(modelConfig?.model)
  );
};

/**
 * Takes the slot a task's run counts under, before the task moves to `running`.
 *
 * @returns `full` when every slot is taken; else the holder to start the run
 *   with, if it holds one
 */
export const claimTaskRunSlot = async (
  { userId, workspaceId }: AgentRunSlotOwner,
  { agentModel, agentRef }: { agentModel: AgentModel; agentRef: string },
): Promise<{ full: boolean; holderId?: string }> => {
  if (!workspaceId && (await runsExternally(agentModel, agentRef))) return { full: false };

  const holderId = `task:${nanoid()}`;
  const { acquired, held } = await acquireTaskRunSlot({
    holderId,
    userId,
    workspaceId: workspaceId ?? undefined,
  });
  if (!acquired) return { full: true };
  return { full: false, ...(held && { holderId }) };
};

/** Gives back the slot of a run that did not start; one that did has moved it to its operation. */
export const releaseTaskRunSlot = async (owner: AgentRunSlotOwner, holderId: string) => {
  try {
    await releaseAgentRunSlot(owner, holderId);
  } catch (error) {
    // The slot lapses on its own.
    console.error('[task-runner] failed to release the run slot:', error);
  }
};
