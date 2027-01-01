import { randomUUID } from 'node:crypto';

import { TRACING_SCENARIOS } from '@lobechat/const';
import type { DecisionPayload, DecisionQuestions } from '@lobechat/model-runtime';
import { StructuredOutputError } from '@lobechat/model-runtime';
import type {
  CreateMessageParams,
  SendMessageServerResponse,
  UserSystemAgentConfigKey,
} from '@lobechat/types';
import {
  AiSendMessageServerSchema,
  DecisionOutputSchema,
  omitServerSpendOrigin,
  RequestTrigger,
  StructureOutputSchema,
} from '@lobechat/types';
import { createTimingHelpers, createTimingRequestId } from '@lobechat/utils';
import { TRPCError } from '@trpc/server';
import debug from 'debug';
import { z } from 'zod';

import { withScopedPermission } from '@/business/server/trpc-middlewares/rbacPermission';
import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { LOADING_FLAT } from '@/const/message';
import { AgentModel } from '@/database/models/agent';
import { MessageModel } from '@/database/models/message';
import { ProjectModel } from '@/database/models/project';
import { ThreadModel } from '@/database/models/thread';
import { TopicModel } from '@/database/models/topic';
import { TopicRepository } from '@/database/repositories/topic';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { unwrapPgError } from '@/server/modules/AgentRuntime/pgError';
import { admitsNewTopics } from '@/server/modules/GoAgentRuntime/admission';
import { knowsGoEngine } from '@/server/modules/GoAgentRuntime/clientCapabilities';
import {
  assertCanUseConversationTargets,
  assertCanUseTopicTargets,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { resolveContext } from '@/server/routers/lambda/_helpers/resolveContext';
import { createRuntimeTRPCError } from '@/server/routers/lambda/_helpers/runtimeTRPCError';
import { resolveAgentReference } from '@/server/services/agent/resolveReference';
import { agentDefaultConversationMode } from '@/server/services/aiAgent/pipeline/agentDefaultConversationMode';
import { resolveUserSentAt } from '@/server/services/aiAgent/sentAt';
import { AiChatService } from '@/server/services/aiChat';
import { AiGenerationService } from '@/server/services/aiGeneration';
import { FileService } from '@/server/services/file';
import { resolveWorkspaceModel } from '@/server/services/systemAgent/workspaceModel';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import { assertLegacyNewTopic, beginLegacyRound } from './_helpers/legacyTurnGuard';

const log = debug('lobe-lambda-router:ai-chat');

const PG_UNIQUE_VIOLATION = '23505';

/**
 * Translate a primary-key collision on a client-supplied id into a CONFLICT.
 *
 * Only reachable once the client mints its own ids. The realistic trigger is a
 * retried send replaying the same ids, not a nanoid collision — so it is a
 * client-correctable condition and must not surface as a 500.
 *
 * The message is deliberately generic: echoing which id collided would let a
 * caller probe for the existence of rows it cannot read.
 */
const rethrowIdConflict = (error: unknown): never => {
  if (unwrapPgError(error)?.code === PG_UNIQUE_VIOLATION) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: 'This message has already been created.',
    });
  }
  const runtimeError = createRuntimeTRPCError(error);
  if (runtimeError) throw runtimeError;
  throw error;
};
const { createPrefixedTimingContext, logTiming, runTimedStage } = createTimingHelpers(
  'lobe-server:chat:lobehub:timing',
);

/**
 * Calls whose model comes from the user's personal Service Model settings. In a
 * workspace without a key for it they run on the default model; every other call
 * names its model on purpose and keeps it.
 */
const PERSONAL_MODEL_TASKS: Partial<Record<string, UserSystemAgentConfigKey>> = {
  [TRACING_SCENARIOS.InputCompletion]: 'inputCompletion',
  [TRACING_SCENARIOS.NextMessageSuggestion]: 'nextMessageSuggestion',
  [TRACING_SCENARIOS.TopicTitle]: 'topic',
};

const aiChatProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  return opts.next({
    ctx: {
      agentModel: new AgentModel(ctx.serverDB, ctx.userId, wsId),
      aiChatService: new AiChatService(ctx.serverDB, ctx.userId, wsId, {
        workTypeOptIn: ctx.workTypeOptIn,
      }),
      aiGenerationService: new AiGenerationService(ctx.serverDB, ctx.userId, wsId),
      fileService: new FileService(ctx.serverDB, ctx.userId, wsId),
      messageModel: new MessageModel(ctx.serverDB, ctx.userId, wsId),
      threadModel: new ThreadModel(ctx.serverDB, ctx.userId, wsId),
      topicRepo: new TopicRepository(ctx.serverDB, ctx.userId, wsId),
    },
  });
});

const aiChatWriteProcedure = aiChatProcedure.use(withScopedPermission('message:create'));

export const aiChatRouter = router({
  resolveConversationMode: aiChatWriteProcedure
    .input(z.object({ topicId: z.string(), fallback: z.enum(['agent', 'chat']) }))
    .mutation(async ({ ctx, input }) => {
      await assertCanUseTopicTargets(
        { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId },
        [input.topicId],
      );
      return beginLegacyRound(
        { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId },
        input.topicId,
        { clientCapabilities: ctx.clientCapabilities, fallback: input.fallback },
      );
    }),
  /**
   * Asks a decision model (e.g. `lobehub/jev-1.14.0`) typed questions about one state and returns
   * its answers with probabilities: `lh generate decide`. The same `runtime.decide` call bot wake
   * and channel routing make, so a prompt can be replayed on the model production uses.
   */
  decide: aiChatWriteProcedure.input(DecisionOutputSchema).mutation(async ({ input, ctx }) => {
    log('decide called with provider: %s, model: %s', input.provider, input.model);

    const tracingId = input.tracing?.tracingId ?? randomUUID();

    try {
      const data = await ctx.aiGenerationService.decide(
        {
          model: input.model,
          provider: input.provider,
          // Validated by `DecisionOutputSchema`, which mirrors the runtime's decision types.
          questions: input.questions as DecisionQuestions,
          state: input.state as DecisionPayload['state'],
        },
        {
          metadata: {
            trigger: RequestTrigger.Chat,
            // Billing attribution is server-only; a client must not choose who pays.
            ...omitServerSpendOrigin(input.metadata),
            userAgent: ctx.userAgent,
          },
          tracing: { ...input.tracing, tracingId },
        },
      );

      return { data, tracingId };
    } catch (error) {
      const runtimeTRPCError = createRuntimeTRPCError(error);
      if (runtimeTRPCError) throw runtimeTRPCError;

      throw error;
    }
  }),

  outputJSON: aiChatWriteProcedure.input(StructureOutputSchema).mutation(async ({ input, ctx }) => {
    log('outputJSON called with provider: %s, model: %s', input.provider, input.model);
    log('messages count: %d', input.messages.length);
    log('schema: %O', input.schema);

    // Pre-allocate the tracing row id so we can return it to the client even
    // though the actual `service.record()` call happens after the response has
    // been sent. Honour the caller-supplied id when
    // one was passed via `tracing.tracingId` — the schema already validates
    // it as UUID, so a malformed value never reaches here.
    const tracingId = input.tracing?.tracingId ?? randomUUID();

    // Always stamp a trigger on metadata so cross-cutting hooks (timing,
    // routing) and the tracing registry have a fallback when the caller
    // forgets to set one. `tracing` carries the structured tracing config
    // (scenario / promptVersion / schemaName / inputHint / ...).
    let data: unknown;
    try {
      const scenario = input.tracing?.scenario;
      const taskKey =
        typeof scenario === 'string' ? PERSONAL_MODEL_TASKS[scenario] : undefined;
      const { model, provider } = taskKey
        ? await resolveWorkspaceModel({
            db: ctx.serverDB,
            model: input.model,
            provider: input.provider,
            taskKey,
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
          })
        : input;

      data = await ctx.aiGenerationService.generateObject(
        {
          messages: input.messages,
          model,
          provider,
          schema: input.schema,
          tools: input.tools,
        },
        {
          metadata: {
            trigger: RequestTrigger.Chat,
            // Billing attribution is server-only; a client must not choose who pays.
            ...omitServerSpendOrigin(input.metadata),
            // Preserve extensible metadata while using the originating request's UA.
            userAgent: ctx.userAgent,
          },
          tracing: { ...input.tracing, tracingId },
        },
      );
    } catch (error) {
      // Schema mode used to resolve unparsable model text (e.g. plain prose) as `undefined`.
      // Keep that as "no result" so best-effort callers such as input completion stay silent;
      // provider, auth and budget failures still map below. Tool mode keeps throwing.
      if (error instanceof StructuredOutputError && !input.tools) {
        log('outputJSON got unparsable structured output: %s', error.message);
        return { data: undefined, tracingId };
      }

      const runtimeTRPCError = createRuntimeTRPCError(error, {
        // Unasked-for background guesses: a failure is not worth a log line per reply.
        silentHandlerLog:
          input.tracing?.scenario === TRACING_SCENARIOS.InputCompletion ||
          input.tracing?.scenario === TRACING_SCENARIOS.NextMessageSuggestion,
      });
      if (runtimeTRPCError) throw runtimeTRPCError;

      throw error;
    }

    log('generateObject completed, result: %O', data);
    return { data, tracingId };
  }),

  sendMessageInServer: aiChatWriteProcedure
    .input(AiSendMessageServerSchema)
    .mutation(async ({ input: rawInput, ctx }) => {
      const context = await resolveContext(
        rawInput,
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      );
      await assertCanUseConversationTargets(
        { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId },
        [context],
      );
      const replyId = rawInput.newAssistantMessage.agentId;
      const replyAgentId =
        replyId && (replyId.startsWith('ssn_') || replyId === 'inbox')
          ? (
              await resolveAgentReference(
                replyId,
                ctx.serverDB,
                ctx.userId,
                ctx.workspaceId ?? undefined,
              )
            ).agentId
          : replyId;
      // An agent that is mentioned directly answers in a thread of its own, which
      // picks its engine. Only the question and the place of the answer are stored here.
      const directMention = !!replyAgentId && !rawInput.groupId;
      const input = {
        ...rawInput,
        agentId: context.agentId ?? undefined,
        sessionId: context.sessionId ?? undefined,
      };
      const timingContext =
        input.newAssistantMessage.provider === 'lobehub'
          ? { requestId: createTimingRequestId(), startedAt: Date.now() }
          : undefined;
      logTiming(timingContext, 'lambda.aiChat.sendMessageInServer:start', {
        hasNewThread: !!input.newThread,
        hasNewTopic: !!input.newTopic,
        hasSessionId: !!input.sessionId,
        hasTopicId: !!input.topicId,
        preloadCount: input.preloadMessages?.length ?? 0,
      });
      log('sendMessageInServer called for agentId: %s', input.agentId);
      // When the user sent this message, stamped on its row; the sender's
      // timezone is read while the topic and thread are set up.
      const sentAtPromise = resolveUserSentAt(ctx.serverDB, ctx.userId);
      log(
        'topicId: %s, newTopic: %O, newThread: %O',
        input.topicId,
        input.newTopic,
        input.newThread,
      );
      const sessionId = input.sessionId;

      let topicId = input.topicId!;
      let threadId = input.threadId;
      let createdThreadId: string | undefined;

      let isCreateNewTopic = false;
      let agentTouchUpdatedAtTask: Promise<void> | undefined;

      // create topic if there should be a new topic
      if (input.newTopic) {
        // A client that knows the Go engine is told to send there. Any other goes on here.
        const admitsGo = await admitsNewTopics();
        if (!directMention && admitsGo && knowsGoEngine(ctx.clientCapabilities))
          await assertLegacyNewTopic(ctx.agentModel, input.agentId, {
            topicId: input.newTopic.id,
            userMessageId: input.newUserMessage.id,
          });
        log('creating new topic with title: %s', input.newTopic.title);
        const { projectId } = input.newTopic;
        if (
          projectId &&
          !(await new ProjectModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined).findById(
            projectId,
          ))
        )
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Project not found' });
        const topicItem = await runTimedStage(
          timingContext,
          'lambda.aiChat.topic.create',
          () => {
            const payload = {
              agentId: input.agentId,
              // Without a turn of its own, the topic takes the engine its agent is set to.
              followAgentEngine: directMention && admitsGo,
              groupId: input.groupId,
              messages: input.newTopic!.topicMessageIds,
              metadata: input.newTopic!.metadata,
              model: input.newTopic!.model,
              projectId,
              provider: input.newTopic!.provider,
              sessionId,
              title: input.newTopic!.title,
              trigger: input.newTopic!.trigger,
            };
            const modelTiming = createPrefixedTimingContext(
              timingContext,
              'lambda.aiChat.topic.create',
            );
            // `newTopic.id` is the id the client already rendered this
            // conversation under; honour it so the topic never changes id
            // mid-flight. Absent (older client) → the model mints one.
            return modelTiming
              ? ctx.topicRepo.create(payload, input.newTopic!.id, modelTiming)
              : ctx.topicRepo.create(payload, input.newTopic!.id);
          },
          {
            messageCount: input.newTopic.topicMessageIds?.length ?? 0,
            trigger: input.newTopic.trigger,
          },
        ).catch(rethrowIdConflict);
        topicId = topicItem.id;
        isCreateNewTopic = true;
        log('new topic created with id: %s', topicId);

        // update agent's updatedAt to reflect new activity
        if (input.agentId) {
          agentTouchUpdatedAtTask = runTimedStage(
            timingContext,
            'lambda.aiChat.agent.touchUpdatedAt',
            async () => {
              await ctx.agentModel.touchUpdatedAt(input.agentId!);
            },
            { hasAgentId: true },
          ).catch((error) => {
            console.error('[aiChat] Failed to touch agent updatedAt:', error);
          });
          log('agent updatedAt touch scheduled for agentId: %s', input.agentId);
        }
      }

      const topicModel = new TopicModel(ctx.serverDB, ctx.userId, ctx.workspaceId ?? undefined);
      const defaultMode = await agentDefaultConversationMode(
        { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId ?? undefined },
        input.agentId,
      );
      // A mention answers beside the rounds of the topic, which keeps its engine.
      const conversationMode = directMention
        ? await topicModel.resolveConversationMode(topicId, defaultMode)
        : await beginLegacyRound(
            { db: ctx.serverDB, userId: ctx.userId, workspaceId: ctx.workspaceId },
            topicId,
            {
              agentId: input.agentId,
              clientCapabilities: ctx.clientCapabilities,
              fallback: defaultMode,
              // A just-created topic is already a write, so it cannot be retried.
              pending: input.newTopic
                ? undefined
                : {
                    agentId: input.agentId,
                    topicId: input.topicId,
                    userMessageId: input.newUserMessage.id,
                  },
              threadId: input.threadId,
            },
          );

      // create thread if there should be a new thread
      if (input.newThread) {
        log(
          'creating new thread with sourceMessageId: %s, type: %s',
          input.newThread.sourceMessageId,
          input.newThread.type,
        );
        const threadItem = await runTimedStage(
          timingContext,
          'lambda.aiChat.thread.create',
          () =>
            ctx.threadModel.create({
              parentThreadId: input.newThread!.parentThreadId,
              sourceMessageId: input.newThread!.sourceMessageId,
              title: input.newThread!.title,
              topicId,
              type: input.newThread!.type,
            }),
          { threadType: input.newThread.type },
        );
        if (threadItem) {
          threadId = threadItem.id;
          createdThreadId = threadItem.id;
          log('new thread created with id: %s', threadId);
        }
      }

      let parentId = input.newUserMessage.parentId;

      // Server-authoritative parent resolution (concurrent-append race fix).
      //
      // The client derives parentId from a local snapshot of the conversation
      // tail, but that tail can advance server-side without the client knowing
      // — e.g. another assistant turn is persisted while the user is composing
      // or right as they hit send. Trusting the client's stale parentId forks
      // the new user turn off an earlier node instead of the real head, which
      // splits the conversation.
      //
      // For a plain append to an existing topic we re-read the spine head from
      // the DB so the message attaches after the latest assistant turn. Note we
      // anchor on the spine head (latest non-tool, non-signal message), NOT the
      // raw latest row: tool results are inline children of their assistant
      // turn, so a new user turn parents off the assistant, never a tool result.
      // A brand-new topic (no prior messages) or a brand-new thread (must anchor
      // on its explicit branch point / sourceMessageId) keep the client parentId.
      //
      // Fall back to the client parentId when the spine head is absent (no spine
      // message yet), so we never orphan the turn by overwriting it to undefined.
      if (topicId && !input.newTopic && !input.newThread) {
        const resolvedParentId = await runTimedStage(
          timingContext,
          'lambda.aiChat.resolveParentId',
          () => ctx.messageModel.getLatestSpineMessageId({ threadId, topicId }),
          { hasThreadId: !!threadId },
        );
        if (!parentId) {
          parentId = resolvedParentId;
        } else if (resolvedParentId && resolvedParentId !== parentId) {
          // Advance a stale client tail only when the server head is on the
          // SAME branch. A historical taskCallback fork may contain a newer
          // assistant row on a sibling branch; blindly taking the newest row
          // attaches the user's next turn there and the UI drops it after
          // branch reconciliation.
          const advancesClientBranch = await runTimedStage(
            timingContext,
            'lambda.aiChat.validateResolvedParentBranch',
            () =>
              ctx.messageModel.isMessageDescendantOf({
                ancestorId: parentId!,
                descendantId: resolvedParentId,
                topicId,
              }),
            { hasThreadId: !!threadId },
          );
          if (advancesClientBranch) parentId = resolvedParentId;
        }
      }

      if (input.preloadMessages?.length) {
        log('creating %d preload messages before user message', input.preloadMessages.length);

        parentId = await runTimedStage(
          timingContext,
          'lambda.aiChat.preloadMessages.create',
          async () => {
            let latestParentId = parentId;
            for (const preloadMessage of input.preloadMessages!) {
              const payload = {
                agentId: input.agentId,
                content: preloadMessage.content,
                groupId: input.groupId,
                metadata: preloadMessage.metadata,
                parentId: latestParentId,
                plugin: preloadMessage.plugin as CreateMessageParams['plugin'],
                role: preloadMessage.role,
                sessionId,
                threadId,
                tool_call_id: preloadMessage.tool_call_id,
                tools: preloadMessage.tools as CreateMessageParams['tools'],
                topicId,
              };
              const modelTiming = createPrefixedTimingContext(
                timingContext,
                'lambda.aiChat.preloadMessages.create',
              );
              const preloadItem = await (modelTiming
                ? ctx.messageModel.create(payload, undefined, modelTiming)
                : ctx.messageModel.create(payload));

              latestParentId = preloadItem.id;
            }
            return latestParentId;
          },
          { count: input.preloadMessages.length },
        );
      }

      // create user message
      log('creating user message with content length: %d', input.newUserMessage.content.length);

      // Build user message metadata with attached context selections if present.
      const userMessageMetadata =
        input.newUserMessage.metadata ||
        input.newUserMessage.contextSelections?.length ||
        input.newUserMessage.pageSelections?.length
          ? {
              ...input.newUserMessage.metadata,
              ...(input.newUserMessage.contextSelections?.length
                ? { contextSelections: input.newUserMessage.contextSelections }
                : undefined),
              ...(input.newUserMessage.pageSelections?.length
                ? { pageSelections: input.newUserMessage.pageSelections }
                : undefined),
            }
          : undefined;
      const sentAt = await sentAtPromise;

      const createMessagePairPromise = runTimedStage(
        timingContext,
        'lambda.aiChat.messages.createUserAndAssistant',
        () => {
          const userMessage = {
            agentId: input.agentId,
            content: input.newUserMessage.content,
            editorData: input.newUserMessage.editorData,
            files: input.newUserMessage.files,
            groupId: input.groupId,
            metadata: { ...userMessageMetadata, conversationMode, sentAt },
            parentId,
            role: 'user',
            sessionId,
            threadId,
            topicId,
          } satisfies CreateMessageParams;
          const assistantMessage = {
            agentId: replyAgentId ?? input.agentId,
            content: LOADING_FLAT,
            groupId: input.groupId,
            metadata: input.newAssistantMessage.metadata,
            model: input.newAssistantMessage.model,
            provider: input.newAssistantMessage.provider,
            role: 'assistant',
            sessionId,
            threadId,
            topicId,
          } satisfies CreateMessageParams;
          const modelTiming = createPrefixedTimingContext(
            timingContext,
            'lambda.aiChat.messages.createUserAndAssistant',
          );
          return ctx.messageModel.createUserAndAssistantMessages(
            { assistantMessage, userMessage },
            {
              // Ids the client already rendered the pair under. Omitted by an
              // older client, in which case the model mints them as before.
              ids: {
                assistantMessageId: input.newAssistantMessage.id,
                userMessageId: input.newUserMessage.id,
              },
              ...(modelTiming ? { timing: modelTiming } : {}),
            },
          );
        },
        {
          contentLength: input.newUserMessage.content.length,
          fileCount: input.newUserMessage.files?.length ?? 0,
          model: input.newAssistantMessage.model,
          provider: input.newAssistantMessage.provider,
        },
      );
      const { assistantMessage: assistantMessageItem, userMessage: userMessageItem } = await (
        agentTouchUpdatedAtTask
          ? Promise.all([createMessagePairPromise, agentTouchUpdatedAtTask]).then(([pair]) => pair)
          : createMessagePairPromise
      ).catch(rethrowIdConflict);

      const messageId = userMessageItem.id;
      log('user message created with id: %s', messageId);

      log('assistant message created with id: %s', assistantMessageItem.id);

      // retrieve latest messages and topic with
      log('retrieving messages and topics');
      const { messages, topics } = await runTimedStage(
        timingContext,
        'lambda.aiChat.messagesAndTopics.query',
        () =>
          ctx.aiChatService.getMessagesAndTopics({
            agentId: input.agentId,
            groupId: input.groupId,
            includeTopic: isCreateNewTopic,
            sessionId,
            threadId,
            topicFilter: input.topicFilter,
            topicId,
            topicPageSize: input.topicPageSize,
            ...(timingContext
              ? {
                  timingRequestId: timingContext.requestId,
                  timingStartedAt: timingContext.startedAt,
                }
              : {}),
          }),
        { includeTopic: isCreateNewTopic },
      );

      log('retrieved %d messages, %d topics', messages.length, topics?.items?.length ?? 0);
      logTiming(timingContext, 'lambda.aiChat.sendMessageInServer:done', {
        isCreateNewTopic,
        messageCount: messages.length,
        topicCount: topics?.items?.length ?? 0,
      });

      return {
        conversationMode,
        assistantMessageId: assistantMessageItem.id,
        createdThreadId,
        isCreateNewTopic,
        messages,
        topicId,
        topics,
        userMessageId: messageId,
      } as SendMessageServerResponse;
    }),

  archiveToolResult: aiChatProcedure
    .input(
      z.object({
        agentId: z.string().nullish(),
        content: z.string(),
        identifier: z.string().optional(),
        limit: z.number().optional(),
        toolCallId: z.string(),
        topicId: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return archiveToolResultIfNeeded({
        ...input,
        serverDB: ctx.serverDB,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      });
    }),
});
