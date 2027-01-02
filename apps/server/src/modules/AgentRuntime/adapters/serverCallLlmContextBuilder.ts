import {
  type AgentState,
  type CallLLMPayload,
  type ContextBuildInput,
  selectEnableExpertise,
  selectExpertise,
} from '@lobechat/agent-runtime';
import { ChannelIdentifier } from '@lobechat/const';
import {
  cacheEconomicsForProvider,
  contextReplayMessageIds,
  getSlicedMessages,
  promptCacheRole,
  recordedCacheWindow,
  skillChangesByMessage,
  skillsFromSnapshot,
  withContextReplays,
} from '@lobechat/context-engine';
import { gatherContextFacts } from '@lobechat/mecha';
import type { ChatStreamPayload } from '@lobechat/model-runtime';
import { SpanStatusCode } from '@lobechat/observability-otel/api';
import {
  buildContextEngineeringAttributes,
  CONTEXT_ENGINEERING_SPAN_NAME,
  tracer as agentRuntimeTracer,
} from '@lobechat/observability-otel/modules/agent-runtime';
import {
  type ContextReplayHistoryReset,
  type ContextReplaySnapshot,
  RequestTrigger,
  type ResolveToolActivationContext,
  type RuntimeAdditionalContextFragment,
  type UIChatMessage,
} from '@lobechat/types';

import { serverMessagesEngine } from '@/server/modules/Mecha/ContextEngineering';
import { createServerContextFactProviders } from '@/server/modules/Mecha/ContextEngineering/providers';
import { createSandboxContextResolver } from '@/server/modules/Mecha/ContextEngineering/providers/sandboxContext';
import { resolveServerSkillIndex } from '@/server/modules/Mecha/ContextEngineering/providers/skillIndex';
import { mayHaveRunContext, readRunAdditionalContexts } from '@/server/services/aiAgent/runContext';
import {
  type ContextSnapshotStore,
  deletedContextSources,
  heldAgentDocuments,
  loadContextReplays,
  logContextLoss,
  revokedContextSources,
} from '@/server/services/contextReplay';
import { getCurrentExecutionBinding } from '@/server/services/contextReplay/toolDispatch';
import type { PhaseTimer } from '@/server/utils/phaseTimer';
import { timeFunctions, timePart } from '@/server/utils/workTimings';

import type { RuntimePromptContext } from '../context';
import { attachedFiles, listHiddenAttachments } from './attachedFiles';
import { channelProgressReminder } from './channelProgressReminder';
import {
  resolveServerCallLlmContextHints,
  type ServerCallLlmContextHints,
} from './serverCallLlmContextHints';
import type { ServerCallLlmTooling } from './serverCallLlmTooling';
import { contextFactRequest, factsInput } from './serverContextFacts';
import { createToolActivationResolver } from './serverToolActivationContext';

interface BuildServerCallLlmContextInput {
  /**
   * `false` only collects `contextEngineInput`, for the Go engine to build the messages from.
   * `processedMessages` is empty then.
   */
  assemble?: boolean;
  contextReplay?: ContextBuildInput['contextReplay'];
  ctx: RuntimePromptContext;
  llmPayload: CallLLMPayload;
  model: string;
  provider: string;
  /** Where the snapshots of earlier requests are, when not in this server's own store. */
  snapshotStore?: ContextSnapshotStore;
  state: AgentState;
  /** Receives the durations of the phases whose cost grows with the conversation. */
  timer?: PhaseTimer;
  tooling: ServerCallLlmTooling;
}

const TODO_REMINDER_INTERVAL = 10;
const TODO_MUTATION_APIS = new Set(['clearTodos', 'createTodos', 'updateTodos']);

const hasTrailingTodoMutation = (messages: UIChatMessage[]) => {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'tool') return false;

    if (
      message.plugin?.identifier === 'lobe-agent' &&
      TODO_MUTATION_APIS.has(message.plugin.apiName)
    ) {
      return true;
    }
  }

  return false;
};

export interface ServerCallLlmContextBuildResult {
  /** What the message pipeline ran on. The Go engine runs it again on the same input. */
  contextEngineInput?: Parameters<typeof serverMessagesEngine>[0];
  contextReplaySnapshot?: ContextReplaySnapshot;
  executionModel?: string;
  getToolActivationContext?: ResolveToolActivationContext;
  preserveThinkingForPayload?: boolean;
  processedMessages: ChatStreamPayload['messages'];
  resolvedExtendParams?: ServerCallLlmContextHints['resolvedExtendParams'];
  /** The last of `contextEngineInput.additionalContexts`, when it tells what changed in the sandbox. */
  sandboxTail?: RuntimeAdditionalContextFragment;
  shouldReplayAssistantReasoning: boolean;
  /** An explicit operation-level `stream` wins; otherwise the agent's chat config. */
  stream?: boolean;
}

const channelReplyTriggers = new Set<string | undefined>(['channel', RequestTrigger.AgentShare]);

/**
 * What this LLM call carries besides the conversation: the caller's run context
 * (its latest mid-run replacement, else what the run started with), then what
 * the agent itself materialized for this step (graph nodes).
 */
const resolveAdditionalContexts = async (
  operationId: string,
  state: AgentState,
  llmPayload: BuildServerCallLlmContextInput['llmPayload'],
) => {
  const runContexts = mayHaveRunContext(state)
    ? ((await readRunAdditionalContexts(operationId, state)) ?? [])
    : [];
  const stepContexts = llmPayload.additionalContexts ?? [];
  if (runContexts.length === 0 && stepContexts.length === 0) return;
  return [...runContexts, ...stepContexts];
};

const withTail = (
  contexts: Awaited<ReturnType<typeof resolveAdditionalContexts>>,
  ...tail: (RuntimeAdditionalContextFragment | undefined)[]
) => {
  const present = tail.filter((fragment) => fragment !== undefined);
  return present.length > 0 ? [...(contexts ?? []), ...present] : contexts;
};

export const buildServerCallLlmContext = async ({
  assemble = true,
  contextReplay,
  ctx,
  llmPayload,
  model,
  provider,
  snapshotStore,
  state,
  timer,
  tooling,
}: BuildServerCallLlmContextInput): Promise<ServerCallLlmContextBuildResult> => {
  const agentConfig = state.world?.agent;
  if (!agentConfig) {
    return {
      processedMessages: llmPayload.messages as ChatStreamPayload['messages'],
      shouldReplayAssistantReasoning: false,
    };
  }

  const { operationId, stepIndex } = ctx;
  const { resolved, resolvedSkills, toolDiscoveryConfig, activeDeviceId, executionTarget } =
    tooling;
  const topicId = ctx.topicId ?? state.origin?.topicId;
  const contextHints = await timePart('contextHints', () =>
    resolveServerCallLlmContextHints({
      ctx,
      llmPayload,
      model,
      provider,
      topicId,
      trigger: typeof state.origin?.trigger === 'string' ? state.origin.trigger : undefined,
      userAgent: state.principal?.audit?.userAgent,
      world: state.world,
    }),
  );
  const {
    capabilities,
    enableAgentMode,
    executionModel,
    historyCount,
    messagesForContext,
    modelDisplayName,
    modelKnowledgeCutoff,
    preserveThinkingForPayload,
    resolvedExtendParams,
    shouldReplayAssistantReasoning,
  } = contextHints;

  const agentId = state.origin?.agentId;
  const isolatedVisitorUserId = state.principal?.actor?.isolatedVisitorUserId;
  const replayContext = isolatedVisitorUserId ? undefined : contextReplay;
  const promptCacheDuration =
    resolvedExtendParams?.enabledContextCaching === false
      ? (false as const)
      : resolvedExtendParams?.contextCachingTTL;
  // The three index snapshots must anchor changes to the same turn the model sees.
  const indexMessages =
    promptCacheDuration !== false && (provider === 'anthropic' || provider === 'bedrock')
      ? messagesForContext.flatMap((message) => {
          const role = promptCacheRole(message);
          if (!role) return [];
          return role === message.role ? [message] : [{ ...message, role: 'user' as const }];
        })
      : messagesForContext;
  const indexTurn = {
    cacheTtlMs:
      (promptCacheDuration === false
        ? undefined
        : recordedCacheWindow(
            indexMessages,
            indexMessages.findLastIndex((m) => m.role === 'user'),
            { model, provider },
          )) ?? cacheEconomicsForProvider(provider).ttlMs,
    messages: indexMessages,
    // The engine drops older messages when history is limited; a change note
    // on a dropped message no longer reaches the model.
    visibleMessages: getSlicedMessages(messagesForContext, {
      enableHistoryCount: agentConfig.chatConfig?.enableHistoryCount ?? undefined,
      historyCount,
    }),
  };

  // Which facts this turn needs is decided by the shared rules; the server
  // only answers the lookups they ask for.
  const liveSkills = resolvedSkills?.enabledSkills ?? [];
  // The cloud-sandbox prompt blocks render from a snapshot; a change since
  // (e.g. the topic's folder cleared mid-stream) is noted after the prefix.
  const sandboxContext = createSandboxContextResolver({ agentId, ctx, state, turn: indexTurn });
  const factProviders = timeFunctions(
    createServerContextFactProviders({ ctx, documentIndexTurn: indexTurn, state }),
  );
  const [facts, skillIndexSnapshot] = await Promise.all([
    contextFactRequest({
      activeDeviceId,
      ctx,
      enabledToolIds: resolved.enabledToolIds,
      executionTarget,
      messages: messagesForContext,
      state,
      toolDiscoveryConfig,
    }).then((request) =>
      gatherContextFacts(
        request,
        // The providers otherwise read live owner documents, account details,
        // references and credentials on every step, outside the agent snapshot.
        isolatedVisitorUserId
          ? {
              getUserInfo: async () => {
                const info = await factProviders.getUserInfo?.(isolatedVisitorUserId);
                return { language: info?.language };
              },
            }
          : sandboxContext.wrap(factProviders),
      ),
    ),
    !isolatedVisitorUserId && enableAgentMode !== false
      ? timePart('skillIndex', () =>
          resolveServerSkillIndex({
            agentId,
            ctx,
            skills: liveSkills,
            state,
            turn: indexTurn,
          }),
        ).catch(() => undefined)
      : Promise.resolve(undefined),
  ]);

  const sandboxOutcome = await timePart('sandboxContext', () => sandboxContext.finish());

  const effectiveSkills = skillIndexSnapshot
    ? skillsFromSnapshot(liveSkills, skillIndexSnapshot)
    : liveSkills;
  const skillChanges = skillIndexSnapshot ? skillChangesByMessage(skillIndexSnapshot) : undefined;

  const documentAgentId = state.origin?.editingAgentId ?? agentId;
  const time = <T>(name: string, fn: () => Promise<T>) =>
    timePart(name, () => (timer ? timer.time(name, fn) : fn()));

  const {
    invalidatedBy,
    snapshots,
    storeFailed: contextReplayStoreFailed,
  } = replayContext
    ? await time('loadContextReplays', () =>
        loadContextReplays(
          {
            db: ctx.serverDB,
            userId: ctx.userId!,
            workspaceId: ctx.workspaceId,
            agentId: documentAgentId,
            shareVisitor: state.principal?.actor?.shareVisitor ?? ctx.agentShareVisitor,
            topicId,
          },
          [...contextReplayMessageIds(messagesForContext), replayContext.invocationId],
          snapshotStore,
        ),
      )
    : {
        invalidatedBy: [],
        snapshots: {} as Record<string, ContextReplaySnapshot>,
        storeFailed: false,
      };
  const runTopicLoader =
    !isolatedVisitorUserId &&
    !ctx.agentShareVisitor &&
    !!topicId &&
    topicId === (state.origin?.topicId ?? ctx.topicId)
      ? factProviders.readRunTopic
      : undefined;
  const replayExecutionBinding = replayContext
    ? (snapshots[replayContext.invocationId]?.executionBinding ??
      replayContext.committedSnapshot?.executionBinding ??
      state.binding?.executionBinding)
    : undefined;
  const executionBinding =
    (contextReplay || isolatedVisitorUserId) &&
    (replayExecutionBinding ??
      (await timePart('executionBinding', () =>
        getCurrentExecutionBinding({
          db: ctx.serverDB,
          userId: ctx.userId!,
          workspaceId: ctx.workspaceId,
          agentId: agentId!,
          topicId,
          includeShareVisitor: true,
          isolatedVisitorUserId,
          ...(runTopicLoader && { topic: runTopicLoader }),
        }),
      )));
  if (executionBinding) state.binding = { ...state.binding, executionBinding };
  const hiddenFileIds = await timePart('hiddenFiles', () =>
    listHiddenAttachments(
      ctx,
      state,
      (agentConfig.files ?? []).flatMap((file: { id?: string | null }) =>
        file.id ? [file.id] : [],
      ),
      agentId,
    ),
  );
  const documentAccess = {
    agentId: documentAgentId,
    db: ctx.serverDB,
    shareVisitor: state.principal?.actor?.shareVisitor ?? ctx.agentShareVisitor,
    topicId,
    userId: ctx.userId!,
    workspaceId: ctx.workspaceId,
  };
  const contextEngineInput = {
    ...(replayContext && {
      contextReplay: {
        ...replayContext,
        actorId: agentId,
        executionBinding: executionBinding || undefined,

        sourceIdsByProvider: {
          ProjectContextInjector: state.origin?.projectId
            ? [`project:${state.origin.projectId}`]
            : [],
          TaskManagerContextInjector: state.origin?.taskId ? [`task:${state.origin.taskId}`] : [],
        },
        findDeletedSources: (ids: string[]) => deletedContextSources(documentAccess, ids),
        findHeldDocuments: (ids: string[]) => heldAgentDocuments(documentAccess, ids),
        validateSources: (ids: string[]) => revokedContextSources(documentAccess, ids),
        committedSnapshot: snapshots[replayContext.invocationId],
        onHistoryReset: (reset: ContextReplayHistoryReset) =>
          logContextLoss({
            agentId,
            event: 'history_reset',
            invalidatedSnapshots: reset.invalidatedSnapshots,
            keptMessages: reset.keptMessages,
            operationId,
            requested: reset.requested,
            // A snapshot invalidated on load no longer lists its sources; `invalidatedBy` does.
            sources: [...reset.revokedSourceIds, ...invalidatedBy],
            stepIndex,
            topicId,
            totalMessages: reset.totalMessages,
            userId: ctx.userId!,
            workspaceId: ctx.workspaceId,
          }),
        runtimeContext: {
          environment: executionTarget,
          deviceId: activeDeviceId,
          replyLanguage:
            typeof facts.variables.language === 'string' ? facts.variables.language : undefined,
        },
      },
    }),
    additionalContexts: withTail(
      await timePart('additionalContexts', () =>
        resolveAdditionalContexts(operationId, state, llmPayload),
      ),
      sandboxOutcome.tail,
      state.origin?.trigger === 'channel' && !state.origin.lineage?.isSubAgent && !state.forceFinish
        ? channelProgressReminder({
            manifest: resolved.promptManifestMap[ChannelIdentifier],
            messages: messagesForContext,
            startedAt: state.createdAt,
          })
        : undefined,
    ),
    attachmentPreviewFileIds: llmPayload.attachmentPreviewFileIds,
    // Identity lives on the agent row, not in the prompt text — inject it so
    // the model introduces itself by the user-given name.
    agentIdentity: {
      name: agentConfig.name ?? undefined,
      speakingStyle: agentConfig.chatConfig?.speakingStyle,
      title: agentConfig.title ?? undefined,
    },
    ...factsInput(facts, state),
    agentGroup: state.world?.group,
    userTimezone: state.world?.userTimezone,
    capabilities,
    botPlatformContext: state.world?.channel?.botPlatform,
    // A Channel reply is published to members whose clients (Lobot included) draw only the cards
    // the run drew with lobe-a2ui; an inline fence would reach them, and every preview, as raw JSON.
    inlineVisuals: !channelReplyTriggers.has(state.origin?.trigger),
    discordContext: state.world?.channel?.discord,
    enableExpertise: selectEnableExpertise(state),
    enableHistoryCount: agentConfig.chatConfig?.enableHistoryCount ?? undefined,
    enableStaleToolResultTrim: agentConfig.chatConfig?.enableStaleToolResultTrim ?? undefined,
    evalContext: state.world?.eval,
    runtimePrompt: state.world?.runtimePrompt,
    expertise: selectExpertise(state),
    forceFinish: state.forceFinish,
    historyCount,
    initialContext: (state as any).initialContext?.initialContext,
    // The client path has always fed `chatConfig.inputTemplate` into the engine;
    // the server builder dropped it, so a Gateway run silently skipped the user's
    // input preprocessing (#18109). Same source, both runtimes.
    inputTemplate: agentConfig.chatConfig?.inputTemplate,
    knowledge: {
      // A mount the caller cannot see comes back with a null id. Its empty source id would be
      // judged revoked by context replay and reset the history on every turn.
      fileContents: attachedFiles(agentConfig.files, hiddenFileIds),
      knowledgeBases: agentConfig.knowledgeBases
        ?.filter(
          (knowledgeBase: { enabled?: boolean | null; id?: string | null }) =>
            knowledgeBase.enabled === true && !!knowledgeBase.id,
        )
        .map((knowledgeBase: { id?: string; name?: string }) => ({
          id: knowledgeBase.id ?? '',
          name: knowledgeBase.name ?? '',
        })),
    },
    messages: replayContext
      ? withContextReplays(messagesForContext, snapshots)
      : messagesForContext,
    model,
    modelDisplayName,
    modelKnowledgeCutoff,
    promptCacheDuration,
    provider,
    ...(facts.step.planTodo && {
      planTodo: {
        ...facts.step.planTodo,
        injectTodos:
          hasTrailingTodoMutation(messagesForContext) || stepIndex % TODO_REMINDER_INTERVAL === 0,
      },
    }),
    connectorOwnershipNote: state.world?.connectorOwnershipNote,
    projectInstructions: state.world?.projectInstructions,
    systemRole: agentConfig.systemRole ?? undefined,
    toolDiscoveryConfig: facts.toolDiscoveryConfig,
    toolsConfig: {
      manifests: Object.values(resolved.promptManifestMap),
      tools: resolved.enabledToolIds,
    },
    userMemory: state.world?.userMemory,
    ...(effectiveSkills.length > 0 && {
      skillsConfig: { enabledSkills: effectiveSkills },
    }),
    ...(skillChanges && { skillChanges }),
    ...(sandboxOutcome.changesByMessage && { sandboxChanges: sandboxOutcome.changesByMessage }),
    enableAgentMode,
    ...(facts.step.topicReferences && { topicReferences: facts.step.topicReferences }),
    ...(facts.step.documentReferences && {
      documentReferences: facts.step.documentReferences,
    }),
  };

  const collected = {
    contextEngineInput,
    ...(executionModel && { executionModel }),
    preserveThinkingForPayload,
    resolvedExtendParams,
    ...(sandboxOutcome.tail && { sandboxTail: sandboxOutcome.tail }),
    shouldReplayAssistantReasoning,
    stream: ctx.stream ?? contextHints.stream,
  };
  if (!assemble) return { ...collected, processedMessages: [] };

  const { messages: processedMessages, metadata: ceMetadata } =
    await agentRuntimeTracer.startActiveSpan(
      CONTEXT_ENGINEERING_SPAN_NAME,
      {
        attributes: buildContextEngineeringAttributes({
          hasImages: (messagesForContext as Array<{ content?: unknown }>).some(
            (message) =>
              Array.isArray(message.content) &&
              (message.content as Array<{ type?: string }>).some(
                (part) => part?.type === 'image_url',
              ),
          ),
          historyCompressed:
            Array.isArray(messagesForContext) &&
            messagesForContext.some(
              (message: { role?: string }) => message?.role === 'compressedGroup',
            ),
          knowledgeCount:
            (contextEngineInput.knowledge?.knowledgeBases?.length ?? 0) +
            (contextEngineInput.knowledge?.fileContents?.length ?? 0),
          knowledgeInjected:
            (contextEngineInput.knowledge?.knowledgeBases?.length ?? 0) > 0 ||
            (contextEngineInput.knowledge?.fileContents?.length ?? 0) > 0,
          memoryInjected: Boolean(contextEngineInput.userMemory?.memories),
          messageCount: messagesForContext.length,
          operationId,
          stepIndex,
          systemRoleLength: contextEngineInput.systemRole?.length,
          toolCount: contextEngineInput.toolsConfig?.tools?.length ?? 0,
        }),
      },
      async (ceSpan) => {
        try {
          const result = await time('messagesEngine', () =>
            serverMessagesEngine(contextEngineInput),
          );
          ceSpan.setAttribute('lobehub.context.message_count', result.messages.length);
          return result;
        } catch (error) {
          ceSpan.recordException(error as Error);
          ceSpan.setStatus({
            code: SpanStatusCode.ERROR,
            message: error instanceof Error ? error.message : String(error),
          });
          throw error;
        } finally {
          ceSpan.end();
        }
      },
    );

  const {
    messages: _inputMsgs,
    toolsConfig: _toolsConfig,
    ...contextEngineInputLite
  } = contextEngineInput;
  ctx.tracingContextEngine?.(
    { ...contextEngineInputLite, toolCount: _toolsConfig?.tools?.length ?? 0 },
    processedMessages,
    contextReplayStoreFailed ? { ...ceMetadata, contextReplayStoreFailed: true } : ceMetadata,
  );

  return {
    ...collected,
    ...(!isolatedVisitorUserId && { contextReplaySnapshot: ceMetadata.contextReplaySnapshot }),
    getToolActivationContext: createToolActivationResolver(
      state,
      resolved,
      contextEngineInput,
      processedMessages,
    ),
    processedMessages,
  };
};
