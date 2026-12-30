import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { AgentOperationModel } from '@/database/models/agentOperation';
import type { LobeChatDatabase } from '@/database/type';
import { router } from '@/libs/trpc/lambda';
import { findOwnLiveRuns } from '@/server/services/aiAgent/steerQueue/liveRuns';
import { isTurn } from '@/server/services/goAgentRuntime/turn/identity';
import { stopForUser } from '@/server/services/goAgentRuntime/turn/stop';
import { parkStoppedTaskRun } from '@/server/services/taskLifecycle/reconcileInterrupted';

import {
  assertCanControlOperation,
  assertCanUseAgentRunConversation,
  assertCanUseOperationAgent,
} from './guards';
import { aiAgentWriteProcedure } from './procedures';

const log = debug('lobe-server:ai-agent-router');

/** What `interruptTask` answers; `running` / `stopped` are set when it stopped a whole topic. */
type InterruptTaskResult = {
  deviceCancellationConfirmed?: boolean;
  operationId?: string;
  /** Live runs found on the topic (topic-only stop). */
  running?: number;
  /** Of those, the ones confirmed stopped. */
  stopped?: number;
  success: boolean;
  threadId?: string;
};

/** Whether a stop confirmed the run ended — the same test the client applies. */
const isConfirmedStop = (result: { deviceCancellationConfirmed?: boolean; success: boolean }) =>
  result.deviceCancellationConfirmed ?? result.success;

/**
 * Settle the Task run a user just stopped from its conversation, so the Task
 * reads `paused` right away rather than once the interrupted-run sweep finds
 * it. A failure only defers to that sweep; the stop itself already succeeded.
 */
const parkStoppedRun = async (
  ctx: { serverDB: LobeChatDatabase; userId: string; workspaceId?: string | null },
  operationId: string,
  topicId?: string,
) => {
  try {
    const owner = { userId: ctx.userId, workspaceId: ctx.workspaceId };
    const resolvedTopicId =
      topicId ??
      (
        await new AgentOperationModel(
          ctx.serverDB,
          ctx.userId,
          ctx.workspaceId ?? undefined,
        ).findById(operationId)
      )?.topicId;
    if (!resolvedTopicId) return;
    await parkStoppedTaskRun(ctx.serverDB, owner, { operationId, topicId: resolvedTopicId });
  } catch (error) {
    console.error('[aiAgent.interruptTask] parking the stopped task run failed', {
      error,
      operationId,
    });
  }
};

/**
 * Schema for interruptTask - interrupt a running task
 */
const InterruptTaskSchema = z
  .object({
    /** Operation ID */
    operationId: z.string().optional(),
    /** Thread ID */
    threadId: z.string().optional(),
    /**
     * Topic ID — used to cancel device-backed heterogeneous agent tasks.
     * When provided and the topic's runningOperation has a deviceId, the server
     * will dispatch a cancelHeteroTask tool call to kill the device process.
     * On its own (no operation or thread), stops every live run the caller
     * owns on the topic's main line (`lh topic stop`).
     */
    topicId: z.string().optional(),
  })
  .refine((data) => data.threadId || data.operationId || data.topicId, {
    message: 'Either threadId, operationId or topicId must be provided',
  });

/**
 * Schema for setQueuedMessages - flag queued follow-ups on a running operation
 */
const SetQueuedMessagesSchema = z.object({
  operationId: z.string(),
  /**
   * The Follow-up behavior of the first message the composer holds, which
   * decides whether the run hands its turn back for it. Older clients omit it:
   * the user's setting decides then.
   */
  followUpMode: z.enum(['queue', 'steer']).optional(),
  /** Whether the composer still holds user messages queued behind the run. */
  pending: z.boolean(),
});

const StartExecutionSchema = z.object({
  context: z.any().optional(),
  delay: z.number().optional().default(1000),
  operationId: z.string(),
  priority: z.enum(['high', 'normal', 'low']).optional().default('normal'),
});

export const runControlRouter = router({
  interruptTask: aiAgentWriteProcedure
    .input(InterruptTaskSchema)
    .mutation(async ({ input, ctx }): Promise<InterruptTaskResult> => {
      const { threadId, operationId, topicId } = input;

      log('interruptTask: threadId=%s, operationId=%s, topicId=%s', threadId, operationId, topicId);

      // A topic alone: stop the caller's own live runs on its main line.
      if (!operationId && !threadId && topicId) {
        await assertCanUseAgentRunConversation({
          db: ctx.serverDB,
          topicId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        const runIds = await findOwnLiveRuns(
          { db: ctx.serverDB, workspaceId: ctx.workspaceId ?? undefined },
          { threadId: null, topicId, userId: ctx.userId },
        );
        let stopped = 0;
        for (const runId of runIds) {
          // One Go turn that cannot be stopped must not leave the others running.
          try {
            const result = isTurn(runId)
              ? await stopForUser(ctx.serverDB, runId, ctx.userId)
              : await ctx.aiAgentService.interruptTask({ operationId: runId, topicId });
            if (result.success) stopped += 1;
            if (isConfirmedStop(result)) await parkStoppedRun(ctx, runId, topicId);
          } catch (error) {
            if (!isTurn(runId)) throw error;
            console.error('[aiAgent.interruptTask] stopping a live run failed', {
              error,
              operationId: runId,
            });
          }
        }
        // `success: false` when a run could not be confirmed stopped (a device
        // process that did not answer): it stays live so the stop can be retried.
        return {
          operationId: runIds[0],
          running: runIds.length,
          stopped,
          success: stopped === runIds.length,
        };
      }

      // A thread stop ends the run recorded on the thread. Threads are listed
      // to anyone who may view the conversation, so the thread id alone is not
      // enough: the run it names goes through the same control check.
      let controlledOperationId = operationId;
      if (!controlledOperationId && threadId) {
        const thread = await ctx.threadModel.findById(threadId);
        if (!thread) throw new TRPCError({ code: 'NOT_FOUND', message: 'Thread not found' });
        controlledOperationId = thread.metadata?.operationId;
      }

      if (controlledOperationId) {
        await assertCanControlOperation({
          db: ctx.serverDB,
          operationId: controlledOperationId,
          topicId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
      }

      if (isTurn(controlledOperationId)) {
        const result = await stopForUser(ctx.serverDB, controlledOperationId, ctx.userId);
        if (!threadId) await parkStoppedRun(ctx, controlledOperationId, topicId);
        return result;
      }
      try {
        const result = await ctx.aiAgentService.interruptTask({ operationId, threadId, topicId });
        // A thread stop ends a sub-agent run, never the Task's own run.
        if (!threadId && result.operationId && isConfirmedStop(result)) {
          await parkStoppedRun(ctx, result.operationId, topicId);
        }
        return result;
      } catch (error: any) {
        if (error.message === 'Thread not found') {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Thread not found' });
        }
        if (error.message === 'Operation ID not found') {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Operation ID not found' });
        }
        throw error;
      }
    }),
  /**
   * Tell a running server operation whether the composer still holds user
   * messages queued behind it. The run reads the flag at its next step
   * boundary and ends the turn early, so the queued follow-up starts as the
   * next turn instead of waiting for the whole run to finish.
   */
  setQueuedMessages: aiAgentWriteProcedure
    .input(SetQueuedMessagesSchema)
    .mutation(async ({ input, ctx }) => {
      log('setQueuedMessages: operationId=%s, pending=%s', input.operationId, input.pending);

      return ctx.aiAgentService.setQueuedMessages(input);
    }),
  startExecution: aiAgentWriteProcedure
    .input(StartExecutionSchema)
    .mutation(async ({ input, ctx }) => {
      const { operationId, context, priority, delay } = input;

      log('Starting execution for operation %s', operationId);

      await assertCanControlOperation({
        db: ctx.serverDB,
        operationId,
        requireKnownOperation: true,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      await assertCanUseOperationAgent({
        db: ctx.serverDB,
        operationId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });

      if (isTurn(operationId)) throw new TRPCError({ code: 'CONFLICT' });

      // Start execution using AgentRuntimeService
      const result = await ctx.agentRuntimeService.startExecution({
        context,
        delay,
        operationId,
        priority,
      });

      return {
        ...result,
        message: 'Agent execution started successfully',
        timestamp: new Date().toISOString(),
      };
    }),
});
