import { randomUUID } from 'node:crypto';

import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { redisService } from '@/server/services/redis';

import type { ComposerRunContext } from '../composerRun';
import { appendBoundFollowUp } from './append';
import type { QueuedFollowUp } from './index';
import { isRunAlive } from './liveRuns';

export type SubAgentSteerOutcome =
  | { queued: true }
  /**
   * `ended`: the run finished before the instruction was stored, so the caller
   * continues the thread with a new run instead. `full` / `unavailable`: it
   * was not stored and nothing will deliver it. `unknown`: the write failed
   * twice and may still have landed, or it landed and the check after it
   * failed — the run may already be following it, so sending it again could
   * run it twice.
   */
  | { queued: false; reason: 'ended' | 'full' | 'unavailable' | 'unknown' };

/**
 * Queue a parent agent's new instruction behind its running `callSubAgent`
 * child, on the child's isolation thread. The child's step loop takes it in
 * before its next LLM call (`injectQueuedFollowUp`), the same way a running
 * conversation takes in a follow-up the user typed behind it.
 */
export const queueSubAgentSteer = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  params: {
    agentId: string;
    groupId?: string | null;
    id?: string;
    instruction: string;
    operationId: string;
    threadId: string;
    topicId: string;
  },
): Promise<SubAgentSteerOutcome> => {
  const { agentId, groupId, instruction, operationId, threadId, topicId } = params;
  const scope = { threadId, topicId, userId: ctx.userId };
  const entry: QueuedFollowUp = {
    createdAt: Date.now(),
    id: params.id ?? randomUUID(),
    // A Go turn may only take it in, never leave it for a turn of its own.
    ...(isTurn(operationId) && { followUpMode: 'steer' as const, joinOnly: true }),
    request: {
      agentId,
      appContext: { groupId: groupId ?? undefined, threadId, topicId },
      prompt: instruction,
    },
    subAgentSteer: true,
    userId: ctx.userId,
  };

  const outcome = await appendBoundFollowUp(ctx, operationId, { entry, scope }, () =>
    isPastLastRead(ctx, operationId),
  );
  return outcome === 'queued' ? { queued: true } : { queued: false, reason: outcome };
};

/** A seal that cannot be read counts as set: taking the entry back is the safe side. */
const isPastLastRead = async (
  ctx: Pick<ComposerRunContext, 'db' | 'userId' | 'workspaceId'>,
  operationId: string,
): Promise<boolean> => {
  const sealed = await redisService.steerQueue.isSealed(operationId).catch(() => true);
  if (sealed !== false) return true;

  return !(await isRunAlive({ db: ctx.db, workspaceId: ctx.workspaceId }, ctx.userId, operationId));
};
