import { randomUUID } from 'node:crypto';

import type { ExecAgentResult } from '@lobechat/types';
import {
  ComposerUserMessageSchema,
  entityIdPattern,
  firstSendWorktreeSchema,
  RequestTrigger,
  UserInterventionConfigSchema,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import pMap from 'p-map';
import { z } from 'zod';

import {
  type AgentInterventionShareVisitorScope,
  type AgentInterventionSourceAction,
  resolveAgentInterventionBySource,
} from '@/business/server/agent-run/agentInterventionReview';
import { AgentOperationModel } from '@/database/models/agentOperation';
import type { MessageModel } from '@/database/models/message';
import { HumanApprovalAlreadyResolvedError } from '@/database/models/message';
import { TopicRepository } from '@/database/repositories/topic';
import { router } from '@/libs/trpc/lambda';
import { unwrapPgError } from '@/server/modules/AgentRuntime/pgError';
import { toClientExecAgentResult } from '@/server/routers/lambda/_helpers/groupMemberContinuationResult';
import { assertCanUseWorkspaceAgent } from '@/server/routers/lambda/_helpers/workspaceAgentGuard';
import { cancelRunSlotWaiter } from '@/server/services/agentRuntime/runSlots';
import { topicQueueSlotHolder } from '@/server/services/agentRuntime/runSlotWake';
import { startComposerRun } from '@/server/services/aiAgent/composerRun';
import { createAgentConfigResolver } from '@/server/services/aiAgent/pipeline/precreatedTopic';
import { wakeWorktreeTurn } from '@/server/services/aiAgent/pipeline/scheduledTopicDispatch';
import { submitWorktreeTurn } from '@/server/services/aiAgent/pipeline/submitWorktreeTurn';
import { RequestedDeviceIgnoredError } from '@/server/services/aiAgent/pipeline/turnSetup';
import { AgentRelayHopLimitError } from '@/server/services/aiAgent/sourceAttribution';
import {
  ForeignLiveRunError,
  TopicStartReservationError,
  TopicStartTopicNotFoundError,
} from '@/server/services/aiAgent/topicStartReservation';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import type { ExecAgentInput } from './execSchemas';
import {
  ClientRequestTriggerSchema,
  ExecAgentExtensionsSchema,
  ExecAgentSchema,
  ExecAgentsSchema,
  ExecGroupAgentSchema,
  ExecSubAgentTaskSchema,
  foldLegacyUserMessageFields,
  ScheduleAgentRunSchema,
} from './execSchemas';
import { assertCanUseAgentRunConversation } from './guards';
import type { AgentInterventionDispatchContext } from './interventionDispatch';
import { dispatchClaimedAgentIntervention } from './interventionDispatch';
import { aiAgentWriteProcedure } from './procedures';
import {
  acceptsArtboardWorksOf,
  acceptsFileWorksOf,
  acceptsImageToolErrorCardOf,
  acceptsMemberRuntimeEndOf,
} from './utils';

const log = debug('lobe-server:ai-agent-router');

const SubmitWorktreeTurnSchema = z.object({
  agentId: z.string().min(1),
  assistantMessageId: z.string().regex(entityIdPattern('messages')),
  /** Deployment-specific parameters of the new topic; see `ExecAgentExtensionsSchema`. */
  extensions: ExecAgentExtensionsSchema.optional(),
  fileIds: z.array(z.string()).optional(),
  mentionedAgents: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
  /** The model the new topic pins instead of the agent's; see `ExecAgentFieldsSchema.model`. */
  model: z.string().optional(),
  prompt: z.string(),
  projectId: z.string().optional(),
  /** Provider of `model`. */
  provider: z.string().optional(),
  projectWorkingDirectoryId: z.string().optional(),
  selectedSkillIds: z.array(z.string()).optional(),
  selectedToolIds: z.array(z.string()).optional(),
  topicId: z.string().regex(entityIdPattern('topics')),
  userInterventionConfig: UserInterventionConfigSchema.optional(),
  userMessage: ComposerUserMessageSchema.optional(),
  userMessageId: z.string().regex(entityIdPattern('messages')),
  worktree: firstSendWorktreeSchema,
  /** The conversation this topic is opened from; see `ExecAgentFieldsSchema.openedByTopicId`. */
  openedByTopicId: z.string().optional(),
  /** The launching agent's operation; see `ExecAgentFieldsSchema.sourceOperationId`. */
  sourceOperationId: z.string().optional(),
  /** Title of the new topic; without it the topic is named after the prompt. */
  title: z.string().max(255).optional(),
  /** What initiated the run (`cli`, …); defaults to `chat`. */
  trigger: ClientRequestTriggerSchema.optional(),
});

/**
 * Cross-version bridge: older Web clients call execAgent directly with resume
 * payloads and know nothing about the v2 source endpoint. Recover the
 * authoritative operation/batch from the tool rows and claim the same generic
 * intervention before the legacy message CAS can run.
 *
 * Shared by the owner `execAgent` and the share-visitor `shareChat.execAgent`
 * resume paths; `shareVisitor` scopes the claim to the visitor's own share run.
 * Resolves `undefined` when no durable generic row exists (OSS, or a pre-v2
 * row), so the caller continues with the legacy message-row resume.
 */
export const bridgeLegacyResumeToSourceIntervention = async (
  params: {
    messageModel: MessageModel;
    parentMessageId?: string;
    resumeApproval?: ExecAgentInput['resumeApproval'];
    resumeApprovals?: ExecAgentInput['resumeApprovals'];
    resumeToolResult?: ExecAgentInput['resumeToolResult'];
    shareVisitor?: AgentInterventionShareVisitorScope;
  },
  ctx: AgentInterventionDispatchContext,
  /** Forwarded to {@link dispatchClaimedAgentIntervention}; see its `options`. */
  options: {
    acceptsArtboardWorks?: boolean;
    acceptsFileWorks?: boolean;
    acceptsImageToolErrorCard?: boolean;
    acceptsMemberRuntimeEnd?: boolean;
  } = {},
): Promise<ExecAgentResult | undefined> => {
  const {
    messageModel,
    parentMessageId,
    resumeApproval,
    resumeApprovals,
    resumeToolResult,
    shareVisitor,
  } = params;

  const legacyResumeTargets = [
    ...(resumeApprovals ?? []),
    ...(resumeApproval ? [resumeApproval] : []),
    ...(resumeToolResult
      ? [
          {
            decision: 'approved' as const,
            parentMessageId: resumeToolResult.parentMessageId,
            toolCallId: resumeToolResult.toolCallId,
          },
        ]
      : []),
  ];
  if (legacyResumeTargets.length > 0) {
    const plugins = await pMap(
      legacyResumeTargets,
      ({ parentMessageId }) => messageModel.findMessagePlugin(parentMessageId),
      { concurrency: 5 },
    );
    const firstIntervention = plugins[0]?.intervention;
    const hasGenericSource = Boolean(
      firstIntervention?.operationId &&
      firstIntervention.batchId &&
      plugins.every(
        (plugin) =>
          plugin?.intervention?.operationId === firstIntervention.operationId &&
          plugin?.intervention?.batchId === firstIntervention.batchId,
      ),
    );

    if (hasGenericSource) {
      let sourceAction: AgentInterventionSourceAction | undefined;
      if (resumeToolResult) {
        if (resumeToolResult.outcome === 'skipped') {
          sourceAction = { type: 'skip_interaction' };
        } else {
          const pluginState = resumeToolResult.pluginState as
            { askUserAnswers?: Record<string, unknown> } | undefined;
          const answers = pluginState?.askUserAnswers;
          if (
            answers &&
            Object.keys(answers).length > 0 &&
            Object.values(answers).every(
              (answer) =>
                typeof answer === 'string' ||
                (Array.isArray(answer) && answer.every((item) => typeof item === 'string')),
            )
          ) {
            sourceAction = {
              result: answers as Record<string, string | string[]>,
              type: 'submit_answers',
            };
          }
        }
      } else if (legacyResumeTargets.every(({ decision }) => decision === 'approved')) {
        // The legacy resume envelope has neither staged edits nor remember
        // intent. Cloud therefore compares the durable revision with the
        // authoritative message arguments and rejects a pre-mutated old
        // edit as stale with a refresh-required conflict; it must never
        // reinterpret already-written client state as an atomic edit.
        // Old clients may also have changed their personal allow-list
        // before this call, which remains a rollout-only non-atomic edge.
        // Current Web sends both edits and remember through the source
        // endpoint before any side effect.
        sourceAction = { scope: 'once', type: 'approve_tool' };
      } else if (
        legacyResumeTargets.every(
          ({ decision }) => decision === 'rejected' || decision === 'rejected_continue',
        )
      ) {
        const reasons = [
          ...new Set(
            legacyResumeTargets
              .map(({ rejectionReason }) => rejectionReason)
              .filter((reason): reason is string => Boolean(reason)),
          ),
        ];
        sourceAction = {
          ...(reasons.length === 1 && { reason: reasons[0] }),
          type: 'reject_continue',
        };
      }

      if (!sourceAction) {
        throw new Error('Unsupported legacy intervention payload for a durable generic row');
      }

      const sourceResolution = await resolveAgentInterventionBySource({
        action: sourceAction,
        actorUserId: ctx.userId,
        batchId: firstIntervention!.batchId!,
        operationId: firstIntervention!.operationId!,
        resolutionRequestId: randomUUID(),
        targets: legacyResumeTargets.map(({ parentMessageId, toolCallId }) => ({
          toolCallId,
          toolMessageId: parentMessageId,
        })),
        ...(shareVisitor && { shareVisitor }),
        workspaceId: ctx.workspaceId ?? undefined,
      });
      if (sourceResolution.handled) {
        if (sourceResolution.state === 'already_resolved') {
          throw new HumanApprovalAlreadyResolvedError(parentMessageId ?? 'intervention');
        }
        const dispatch = await dispatchClaimedAgentIntervention(sourceResolution, ctx, options);
        if (!dispatch.execution) {
          throw new Error('Durable intervention resume did not create an operation');
        }
        return toClientExecAgentResult(dispatch.execution);
      }
    }
  }

  return undefined;
};

export const execRouter = router({
  execAgent: aiAgentWriteProcedure.input(ExecAgentSchema).mutation(async ({ input, ctx }) => {
    const {
      agentId,
      slug,
      prompt,
      appContext,
      existingMessageIds = [],
      parentMessageId,
      resumeApproval,
      resumeApprovals,
      resumeToolResult,
      supersedeLiveRun = true,
    } = input;

    log('execAgent: identifier=%s, prompt=%s', agentId || slug, prompt.slice(0, 50));

    try {
      await assertCanUseWorkspaceAgent({
        agentId,
        db: ctx.serverDB,
        groupId: appContext?.groupId,
        slug,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });
      await assertCanUseAgentRunConversation({
        db: ctx.serverDB,
        messageIds: [
          ...existingMessageIds,
          parentMessageId,
          // A new subtopic branches off an existing message — authorize that
          // anchor too, or a caller could fork a thread off someone else's turn.
          appContext?.newThread?.sourceMessageId,
          resumeApproval?.parentMessageId,
          // Every batch target is authorized too — a caller must not be able to
          // slip a message it doesn't own into the list behind an owned anchor.
          ...(resumeApprovals ?? []).map((decision) => decision.parentMessageId),
          resumeToolResult?.parentMessageId,
        ],
        // The topic this one is opened from receives its reports: authorize it too.
        openedByTopicId: input.openedByTopicId,
        topicId: appContext?.topicId,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId,
      });

      const bridged = await bridgeLegacyResumeToSourceIntervention(
        {
          messageModel: ctx.messageModel,
          parentMessageId,
          resumeApproval,
          resumeApprovals,
          resumeToolResult,
        },
        ctx,
        {
          acceptsArtboardWorks: acceptsArtboardWorksOf(input.streamFeatures),
          acceptsFileWorks: acceptsFileWorksOf(input.streamFeatures),
          acceptsImageToolErrorCard: acceptsImageToolErrorCardOf(input.streamFeatures),
          acceptsMemberRuntimeEnd: acceptsMemberRuntimeEndOf(input.streamFeatures),
        },
      );
      if (bridged) return bridged;

      const { supersedeLiveRun: _supersede, ...request } = foldLegacyUserMessageFields(input);
      const result = await startComposerRun(
        {
          aiAgentService: ctx.aiAgentService,
          clientIp: ctx.clientIp ?? undefined,
          db: ctx.serverDB,
          supersedeLiveRun,
          userAgent: ctx.userAgent ?? undefined,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        },
        {
          ...request,
          acceptsArtboardWorks: acceptsArtboardWorksOf(input.streamFeatures),
          acceptsFileWorks: acceptsFileWorksOf(input.streamFeatures),
          acceptsImageToolErrorCard: acceptsImageToolErrorCardOf(input.streamFeatures),
          acceptsMemberRuntimeEnd: acceptsMemberRuntimeEndOf(input.streamFeatures),
          // A non-superseding start waits on the surface like a server-started
          // follow-up, so a thread's live run is refused as well.
          ...(supersedeLiveRun ? {} : { queuedSuccessor: true }),
        },
      );

      return toClientExecAgentResult(result);
    } catch (error: any) {
      console.error('execAgent failed: %O', error);

      if (error instanceof TRPCError) {
        throw error;
      }

      // The topic was deleted before the run could start on it; nothing was
      // written, and retrying cannot succeed.
      if (error instanceof TopicStartTopicNotFoundError) {
        throw new TRPCError({ cause: error, code: 'NOT_FOUND', message: 'Topic not found.' });
      }

      // A send that must not interrupt found the topic owned by a live run;
      // nothing was written, so the caller can queue it behind that run.
      if (!supersedeLiveRun && error instanceof TopicStartReservationError) {
        throw new TRPCError({
          cause: error,
          code: 'CONFLICT',
          message: 'The conversation is busy with a running turn; queue the message behind it.',
        });
      }

      // Another member's run drives the topic; a send never interrupts it, and
      // nothing was written.
      if (error instanceof ForeignLiveRunError) {
        throw new TRPCError({
          cause: error,
          code: 'CONFLICT',
          message: 'Another member is running this conversation; wait until their turn finishes.',
        });
      }

      // A device the caller required would be dropped by the agent's fixed
      // execution target; nothing was written.
      if (error instanceof RequestedDeviceIgnoredError) {
        throw new TRPCError({ cause: error, code: 'PRECONDITION_FAILED', message: error.message });
      }

      // An agent → agent send past the relay bound: the sending agent has to
      // hand back to a person, so the reason travels to it verbatim.
      if (error instanceof AgentRelayHopLimitError) {
        throw new TRPCError({ cause: error, code: 'TOO_MANY_REQUESTS', message: error.message });
      }

      if (error instanceof HumanApprovalAlreadyResolvedError) {
        throw new TRPCError({
          cause: error,
          code: 'CONFLICT',
          message: 'This approval has already been resolved.',
        });
      }

      // A primary-key collision on a client-supplied id (a retried send
      // replaying the same `clientIds`) is client-correctable — surface it as
      // CONFLICT, not a 500. Generic message on purpose: echoing the id would
      // let a caller probe for rows it cannot read.
      if (unwrapPgError(error)?.code === '23505') {
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'This run has already been created.',
        });
      }

      throw new TRPCError({
        cause: error,
        code: 'INTERNAL_SERVER_ERROR',
        message: `Failed to execute agent: ${error.message}`,
      });
    }
  }),
  /**
   * Defer an agent run to a future time ("send this in 3 hours").
   *
   * Kept separate from `execAgent` rather than folded in behind a `runAt` flag:
   * nothing is executed here, so every run-shaped field of `ExecAgentResult`
   * (operationId, assistantMessageId, autoStarted) would come back empty and
   * every caller would have to branch on it.
   *
   * Cancelling / rescheduling goes through the ordinary topic update mutations —
   * those are already ownership-scoped, and a schedule is just topic state.
   */
  scheduleAgentRun: aiAgentWriteProcedure
    .input(ScheduleAgentRunSchema)
    .mutation(async ({ input, ctx }) => {
      log('scheduleAgentRun: identifier=%s, runAt=%s', input.agentId || input.slug, input.runAt);

      try {
        await assertCanUseWorkspaceAgent({
          agentId: input.agentId,
          db: ctx.serverDB,
          slug: input.slug,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        return await ctx.aiAgentService.scheduleAgentRun({
          ...input,
          clientCapabilities: ctx.clientCapabilities,
          interactiveStart: true,
        });
      } catch (error: any) {
        if (error instanceof TRPCError) throw error;

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to schedule agent run: ${error.message}`,
        });
      }
    }),

  submitWorktreeTurn: aiAgentWriteProcedure
    .input(SubmitWorktreeTurnSchema)
    .mutation(async ({ ctx, input }) => {
      const workspaceId = ctx.workspaceId ?? undefined;
      await assertCanUseWorkspaceAgent({
        agentId: input.agentId,
        db: ctx.serverDB,
        userId: ctx.userId,
        workspaceId,
      });
      // The parent topic receives the new topic's reports: authorize it like `execAgent` does.
      await assertCanUseAgentRunConversation({
        db: ctx.serverDB,
        openedByTopicId: input.openedByTopicId,
        userId: ctx.userId,
        workspaceId,
      });

      let result: Awaited<ReturnType<typeof submitWorktreeTurn>>;
      try {
        result = await submitWorktreeTurn(
          {
            db: ctx.serverDB,
            resolveAgentConfigOrThrow: createAgentConfigResolver(
              ctx.serverDB,
              ctx.userId,
              workspaceId,
            ),
            resolveAgentSender: ctx.aiAgentService.resolveSourceAgentSnapshot,
            userId: ctx.userId,
            workspaceId,
          },
          { ...input, clientCapabilities: ctx.clientCapabilities },
        );
      } catch (error) {
        // An agent → agent send past the relay bound; nothing was written.
        if (error instanceof AgentRelayHopLimitError) {
          throw new TRPCError({ cause: error, code: 'TOO_MANY_REQUESTS', message: error.message });
        }
        throw error;
      }
      if (result.topic.status === 'scheduled') {
        afterUnscoped(() =>
          wakeWorktreeTurn(result.topic.id).catch((error) => {
            console.error('[aiAgent:submitWorktreeTurn] wakeup failed', error);
          }),
        );
      }
      return result;
    }),

  cancelWorktreeTurn: aiAgentWriteProcedure
    .input(z.object({ topicId: z.string() }))
    .mutation(({ ctx, input }) =>
      new TopicRepository(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ).cancelWorktreeStart(input.topicId),
    ),

  cancelQueuedRun: aiAgentWriteProcedure
    .input(z.object({ topicId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const outcome = await ctx.topicModel.cancelWaitingRunSlot(input.topicId);
      if (outcome.status === 'cancelled') {
        await cancelRunSlotWaiter(
          { userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
          topicQueueSlotHolder(input.topicId),
        );
      }
      return outcome;
    }),

  retryWorktreeTurn: aiAgentWriteProcedure
    .input(z.object({ topicId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const topic = await ctx.topicModel.findOwnTopicById(input.topicId);
      const run = topic?.metadata?.scheduledRun;
      if (!topic || run?.kind !== 'worktree_start' || !topic.agentId)
        throw new TRPCError({ code: 'NOT_FOUND', message: 'Worktree send not found.' });
      const workspaceId = ctx.workspaceId ?? undefined;
      await assertCanUseWorkspaceAgent({
        agentId: topic.agentId,
        db: ctx.serverDB,
        userId: ctx.userId,
        workspaceId,
      });
      const operation = await new AgentOperationModel(
        ctx.serverDB,
        ctx.userId,
        workspaceId,
      ).findById(run.operationId);
      if (operation?.status !== 'idle' || operation.topicId !== topic.id)
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'The worktree send has already been dispatched.',
        });
      const scheduledRun = await ctx.topicModel.retryWorktreeStart(topic.id);
      if (!scheduledRun) return false;
      afterUnscoped(() =>
        wakeWorktreeTurn(topic.id, scheduledRun.runAt).catch((error) => {
          console.error('[aiAgent:retryWorktreeTurn] wakeup failed', error);
        }),
      );
      return true;
    }),
  /**
   * Batch execute multiple agents
   * Supports parallel or sequential execution
   */
  execAgents: aiAgentWriteProcedure.input(ExecAgentsSchema).mutation(async ({ input, ctx }) => {
    const { tasks, parallel = true } = input;

    log('execAgents: %d tasks, parallel=%s', tasks.length, parallel);

    type TaskResult = Partial<
      Pick<
        ExecAgentResult,
        | 'engine'
        | 'generation'
        | 'historyRev'
        | 'turnId'
        | 'topicId'
        | 'assistantMessageId'
        | 'userMessageId'
      >
    > & {
      autoStarted?: boolean;
      error?: string;
      operationId?: string;
      success: boolean;
      taskIndex: number;
    };

    const executeTask = async (
      task: (typeof tasks)[number],
      taskIndex: number,
    ): Promise<TaskResult> => {
      const {
        agentId,
        slug,
        prompt,
        appContext,
        autoStart = true,
        deviceId,
        existingMessageIds = [],
        parentMessageId,
        trigger,
      } = task;

      try {
        await assertCanUseWorkspaceAgent({
          agentId,
          db: ctx.serverDB,
          groupId: appContext?.groupId,
          slug,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        await assertCanUseAgentRunConversation({
          db: ctx.serverDB,
          messageIds: [
            ...existingMessageIds,
            parentMessageId,
            task.resumeApproval?.parentMessageId,
            task.resumeToolResult?.parentMessageId,
          ],
          topicId: appContext?.topicId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        const result = await ctx.aiAgentService.execAgent({
          acceptsArtboardWorks: acceptsArtboardWorksOf(task.streamFeatures),
          acceptsFileWorks: acceptsFileWorksOf(task.streamFeatures),
          acceptsImageToolErrorCard: acceptsImageToolErrorCardOf(task.streamFeatures),
          acceptsMemberRuntimeEnd: acceptsMemberRuntimeEndOf(task.streamFeatures),
          // Preserve the per-task identity. A batch may contain independent engines.
          batchStart: true,
          ...(task.commandId && { commandId: task.commandId }),
          ...(task.clientCapabilities && { clientCapabilities: task.clientCapabilities }),
          ...(task.clientIds && !parentMessageId && { clientIds: task.clientIds }),
          clientProtocol: task.clientProtocol,
          includeFinalState: task.includeFinalState,
          llmExecutor: task.llmExecutor,
          agentId,
          appContext,
          autoStart,
          deviceId,
          existingMessageIds,
          // A task that opens a topic carries its deployment parameters too.
          extensions: task.extensions,
          historyRev: task.historyRev,
          maxLlmCalls: task.maxLlmCalls,
          maxSteps: task.maxSteps,
          parentMessageId,
          prompt,
          // When parentMessageId is provided, this is a regeneration/continue — skip user message creation
          resume: !!parentMessageId,
          // NOTICE: the batch route forwards only a subset of `ExecAgentSchema`;
          // other per-turn picks (`selectedToolIds`, `mentionedAgents`, `fileIds`)
          // are still dropped here, as before this field was added.
          selectedSkillIds: task.selectedSkillIds,
          slug,
          trigger: trigger ?? RequestTrigger.Chat,
          // The user message's own content (rich text, attached content), with
          // the deprecated top-level selections folded in like the single route.
          userMessage: foldLegacyUserMessageFields(task).userMessage,
        });

        return {
          autoStarted: result.autoStarted,
          operationId: result.operationId,
          ...(result.engine === 'go-v1' && {
            engine: result.engine,
            generation: result.generation,
            historyRev: result.historyRev,
            turnId: result.turnId,
            topicId: result.topicId,
            assistantMessageId: result.assistantMessageId,
            userMessageId: result.userMessageId,
          }),
          success: true,
          taskIndex,
        };
      } catch (error: any) {
        log('execAgents task %d failed: %O', taskIndex, error);

        return {
          error: error.message || 'Unknown error',
          success: false,
          taskIndex,
        };
      }
    };

    // Execute tasks with pMap for concurrency control
    // parallel=true: concurrency of 5, parallel=false: sequential (concurrency of 1)
    const concurrency = parallel ? 5 : 1;

    const results = await pMap(tasks, (task, index) => executeTask(task, index), { concurrency });

    // Calculate summary
    const succeeded = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;

    return {
      results,
      success: failed === 0,
      summary: {
        failed,
        succeeded,
        total: tasks.length,
      },
    };
  }),
  /**
   * Execute Group Agent (Supervisor) in a single call
   *
   * This endpoint combines message creation and agent execution:
   * 1. Create topic (if needed)
   * 2. Create user message
   * 3. Create assistant message placeholder
   * 4. Trigger Supervisor Agent execution
   * 5. Return operationId for SSE connection + messages for UI sync
   */
  execGroupAgent: aiAgentWriteProcedure
    .input(ExecGroupAgentSchema)
    .mutation(async ({ input, ctx }) => {
      const { agentId, groupId, message, files, topicId, newTopic } = input;

      log('execGroupAgent: agentId=%s, groupId=%s', agentId, groupId);

      try {
        await assertCanUseWorkspaceAgent({
          agentId,
          db: ctx.serverDB,
          groupId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        await assertCanUseAgentRunConversation({
          db: ctx.serverDB,
          messageIds: newTopic?.topicMessageIds,
          topicId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        // Execute group agent
        const result = await ctx.aiAgentService.execGroupAgent({
          agentId,
          files,
          groupId,
          message,
          newTopic,
          topicId,
        });

        // Get messages and topics for UI sync
        // Messages include the assistant message with error if operation failed to start
        const { messages, topics } = await ctx.aiChatService.getMessagesAndTopics({
          agentId,
          groupId,
          includeTopic: result.isCreateNewTopic,
          topicId: result.topicId,
        });

        // Return result with messages/topics - includes error/success fields
        // Frontend can check success to decide whether to connect to SSE stream
        return { ...result, messages, topics };
      } catch (error: any) {
        log('execGroupAgent failed: %O', error);

        if (error instanceof TRPCError) {
          throw error;
        }

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to execute group agent: ${error.message}`,
        });
      }
    }),
  /**
   * Execute SubAgent task (supports both Group and Single Agent mode)
   *
   * This endpoint is called by Supervisor (Group mode) or Agent (Single mode)
   * to delegate tasks to SubAgents. Each task runs in an isolated Thread context.
   *
   * - Group mode: pass groupId, Thread will be associated with the Group
   * - Single Agent mode: omit groupId, Thread will only be associated with the Agent
   */
  execSubAgentTask: aiAgentWriteProcedure
    .input(ExecSubAgentTaskSchema)
    .mutation(async ({ input, ctx }) => {
      const {
        agentId,
        groupId,
        instruction,
        llmExecutor,
        llmRelayChannel,
        parentMessageId,
        parentOperationId,
        title,
        topicId,
        timeout,
      } = input;

      log('execSubAgentTask: agentId=%s, groupId=%s', agentId, groupId);

      try {
        await assertCanUseWorkspaceAgent({
          agentId,
          db: ctx.serverDB,
          groupId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });
        await assertCanUseAgentRunConversation({
          db: ctx.serverDB,
          messageIds: [parentMessageId],
          topicId,
          userId: ctx.userId,
          workspaceId: ctx.workspaceId,
        });

        // External procedure name stays `execSubAgentTask`; the service method is `execSubAgent`.
        return await ctx.aiAgentService.execSubAgent(
          {
            agentId,
            groupId,
            instruction,
            parentMessageId,
            ...(parentOperationId && { parentOperationId }),
            timeout,
            title,
            topicId,
          },
          {
            llmRelay:
              llmExecutor && llmRelayChannel
                ? { channel: llmRelayChannel, executor: llmExecutor }
                : undefined,
          },
        );
      } catch (error: any) {
        log('execSubAgentTask failed: %O', error);

        if (error instanceof TRPCError) {
          throw error;
        }

        throw new TRPCError({
          cause: error,
          code: 'INTERNAL_SERVER_ERROR',
          message: `Failed to execute sub-agent task: ${error.message}`,
        });
      }
    }),
});
