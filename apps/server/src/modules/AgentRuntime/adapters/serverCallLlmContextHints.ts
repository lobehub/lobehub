import {
  type AgentWorldSnapshot,
  type CallLLMPayload,
  stripAssistantReasoningForReplay,
} from '@lobechat/agent-runtime';
import { getSlicedMessages } from '@lobechat/context-engine';
import {
  createFrozenModelParamsProviders,
  type ResolvedModelExtendParamList,
  type ResolvedModelParams,
  resolveHistoryCount,
  resolveModelExtendParamList,
  resolveModelParams,
} from '@lobechat/mecha';
import type { RequestClient, UIChatMessage } from '@lobechat/types';
import { type LobeDefaultAiModelListItem, ModelProvider } from 'model-bank';

import { loadModels } from '@/business/client/model-bank/loadModels';
import { resolveExecutionModelId } from '@/business/server/resolveExecutionModel';
import type { AiModelModel } from '@/database/models/aiModel';
import {
  createServerModelParamsProviders,
  toUserModelRowFacts,
} from '@/server/modules/Mecha/ModelParams/providers';

import type { RuntimePromptContext } from '../context';

interface ResolveServerCallLlmContextHintsInput {
  client?: RequestClient;
  ctx: RuntimePromptContext;
  llmPayload: CallLLMPayload;
  model: string;
  provider: string;
  topicId?: string;
  trigger?: string;
  userAgent?: string;
  world?: AgentWorldSnapshot;
}

export interface ServerCallLlmContextHints extends Pick<
  ResolvedModelParams,
  | 'capabilities'
  | 'enableAgentMode'
  | 'historyCount'
  | 'modelDisplayName'
  | 'modelKnowledgeCutoff'
  | 'preserveThinkingForPayload'
  | 'resolvedExtendParams'
  | 'shouldReplayAssistantReasoning'
  | 'stream'
> {
  /** Concrete model id when the requested model resolves to another model at execution time. */
  executionModel?: string;
  messagesForContext: UIChatMessage[];
}

export type ResolvedModelExtendParams = ResolvedModelExtendParamList;

/**
 * Which extend params a model can consume for this user. Shared by the
 * per-attempt LLM hints and the topic-creation reasoning snapshot
 * (`turnSetup`), so both agree on whether a model is governed by the
 * reasoning extend-params family.
 */
export const resolveModelExtendParamsForUser = async ({
  aiModelModel,
  builtinModels: preloadedModels,
  model,
  provider,
}: {
  aiModelModel: AiModelModel | undefined;
  /** Already-loaded model bank; callers on a hot path pass it to avoid a second load. */
  builtinModels?: LobeDefaultAiModelListItem[];
  model: string;
  provider: string;
}): Promise<ResolvedModelExtendParams> => {
  const builtinModels = preloadedModels ?? (await loadModels());
  const cards = createServerModelParamsProviders({ builtinModels });
  return resolveModelExtendParamList(
    { model, provider },
    aiModelModel
      ? {
          ...cards,
          getUserModelRow: async (m, p) => {
            const row = await aiModelModel.findByIdAndProvider(m, p);
            return row ? toUserModelRowFacts(row) : null;
          },
        }
      : cards,
  );
};

/**
 * The model-parameter facts of one LLM attempt. The rules live in
 * `@lobechat/mecha`; this adapter only supplies the server's lookups and the
 * run's frozen snapshots (media capabilities, search decision).
 */
export const resolveServerCallLlmContextHints = async ({
  client,
  ctx,
  llmPayload,
  model,
  provider,
  topicId,
  trigger,
  userAgent,
  world,
}: ResolveServerCallLlmContextHintsInput): Promise<ServerCallLlmContextHints> => {
  const agentConfig = world?.agent;
  const snapshot = ctx.modelRuntimeConfig;
  const messages = llmPayload.messages as UIChatMessage[];
  const resolvedTopicId = topicId ?? ctx.topicId;
  // Pass only messages inside the active history window so trimmed older
  // attachments cannot influence execution-model routing or overwrite sticky state.
  const visibleMessages = getSlicedMessages(messages, {
    enableHistoryCount: agentConfig?.chatConfig?.enableHistoryCount ?? undefined,
    historyCount: resolveHistoryCount(agentConfig?.chatConfig?.historyCount),
  });

  // Virtual or alias model ids can map to a concrete target model at execution time.
  // Resolve the concrete target before computing model parameters and reasoning replay
  // policies so those match the target model while the request keeps the requested id.
  // Build params as a variable so custom slot implementations that have not yet
  // added optional `client` remain structurally compatible.
  const resolveExecutionModelParams = {
    client,
    messages: visibleMessages,
    model,
    provider,
    topicId: resolvedTopicId,
    trigger,
    userAgent,
    userId: ctx.userId,
    workspaceId: ctx.workspaceId,
  };
  const executionModel =
    (await resolveExecutionModelId(resolveExecutionModelParams).catch((error) => {
      console.error('[serverCallLlmContextHints] Failed to resolve execution model:', error);
      return model;
    })) || model;
  const isRemappedModel = executionModel !== model;

  // The run froze its model facts when the operation was created. Reuse them
  // for the model they were read for: the bank, the user's model row and the
  // reasoning config are then read zero times per step, and a card or effort
  // the user edits mid-run cannot change the payload between two steps. An
  // attempt on another model (a compression model or remapped target), or an
  // operation created before the snapshot existed, resolves live.
  const frozenFacts =
    snapshot?.modelFacts?.model === executionModel && snapshot.modelFacts.provider === provider
      ? snapshot.modelFacts
      : undefined;

  const builtinModels = frozenFacts ? undefined : await loadModels();
  const resolved = await resolveModelParams(
    {
      agent: {
        chatConfig: agentConfig?.chatConfig,
        id: agentConfig?.id,
        preserveThinkingOverride: agentConfig?.preserveThinkingOverride,
        subAgentChatConfigOverride: agentConfig?.subAgentChatConfigOverride,
      },
      // Tool discovery is fixed for the operation; keep native inputs on the
      // same snapshot across retries, settings edits and worker invocations.
      mediaCapabilities:
        frozenFacts?.mediaCapabilities ??
        (snapshot?.model === executionModel && snapshot.provider === provider
          ? snapshot.mediaCapabilities
          : undefined),
      model: executionModel,
      provider,
      searchDecision: world?.searchDecision,
      topicId: resolvedTopicId,
    },
    frozenFacts
      ? createFrozenModelParamsProviders(frozenFacts)
      : isRemappedModel
        ? // A remapped target resolves from the model bank defaults rather than
          // inheriting unrelated per-model user overrides for the hidden target.
          createServerModelParamsProviders({
            builtinModels: builtinModels!,
          })
        : createServerModelParamsProviders({
            builtinModels: builtinModels!,
            serverDB: ctx.serverDB,
            userId: ctx.userId,
            workspaceId: ctx.workspaceId,
          }),
  );

  // Keep the requested model's identity in system prompt metadata when remapped
  // using the same user-row -> provider-card -> canonical-card precedence as
  // `resolveModelParams`, while forwarding capability queries to the concrete model.
  const requestedIdentity = isRemappedModel
    ? await resolveModelExtendParamList(
        { model, provider },
        snapshot?.modelFacts?.model === model && snapshot.modelFacts.provider === provider
          ? createFrozenModelParamsProviders(snapshot.modelFacts)
          : createServerModelParamsProviders({
              builtinModels: builtinModels ?? (await loadModels()),
              serverDB: ctx.serverDB,
              userId: ctx.userId,
              workspaceId: ctx.workspaceId,
            }),
      )
    : undefined;
  const requestedDisplayName =
    requestedIdentity?.userModelRow?.displayName ??
    requestedIdentity?.modelCard?.displayName ??
    (provider === ModelProvider.LobeHub
      ? requestedIdentity?.canonicalModelCard?.displayName
      : undefined) ??
    undefined;
  const requestedKnowledgeCutoff =
    requestedIdentity?.modelCard?.knowledgeCutoff ??
    (provider === ModelProvider.LobeHub
      ? requestedIdentity?.canonicalModelCard?.knowledgeCutoff
      : undefined) ??
    undefined;

  const remapModelArg = (targetModel: string, targetProvider: string) =>
    isRemappedModel && targetModel === model && targetProvider === provider
      ? executionModel
      : targetModel;

  const capabilities = isRemappedModel
    ? {
        isCanUseAudio: (targetModel: string, targetProvider: string) =>
          resolved.capabilities.isCanUseAudio(
            remapModelArg(targetModel, targetProvider),
            targetProvider,
          ),
        isCanUseFC: (targetModel: string, targetProvider: string) =>
          resolved.capabilities.isCanUseFC(
            remapModelArg(targetModel, targetProvider),
            targetProvider,
          ),
        isCanUseVideo: (targetModel: string, targetProvider: string) =>
          resolved.capabilities.isCanUseVideo(
            remapModelArg(targetModel, targetProvider),
            targetProvider,
          ),
        isCanUseVision: (targetModel: string, targetProvider: string) =>
          resolved.capabilities.isCanUseVision(
            remapModelArg(targetModel, targetProvider),
            targetProvider,
          ),
      }
    : resolved.capabilities;

  return {
    capabilities,
    enableAgentMode: resolved.enableAgentMode,
    ...(isRemappedModel && { executionModel }),
    historyCount: resolved.historyCount,
    messagesForContext: resolved.shouldReplayAssistantReasoning
      ? messages
      : stripAssistantReasoningForReplay(messages),
    modelDisplayName: isRemappedModel ? requestedDisplayName : resolved.modelDisplayName,
    modelKnowledgeCutoff: isRemappedModel
      ? requestedKnowledgeCutoff
      : resolved.modelKnowledgeCutoff,
    preserveThinkingForPayload: resolved.preserveThinkingForPayload,
    resolvedExtendParams: resolved.resolvedExtendParams,
    shouldReplayAssistantReasoning: resolved.shouldReplayAssistantReasoning,
    stream: resolved.stream,
  };
};
