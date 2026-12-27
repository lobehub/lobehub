import { BRANDING_PROVIDER } from '@lobechat/business-const/branding';
import {
  isDeepSeekThinkingEligibleModel,
  isDeepSeekV4FamilyModel,
} from '@lobechat/model-runtime/providers/deepseek/modelId';
import { isKimiAlwaysPreserveThinkingModel } from '@lobechat/model-runtime/providers/moonshot/modelId';
import {
  applyModelExtendParams,
  resolveEffectiveReasoningChatConfig,
} from '@lobechat/model-runtime/utils/modelExtendParams';
import type { LobeAgentChatConfig } from '@lobechat/types';
import { normalizeAgentChatConfigMode } from '@lobechat/types';
import debug from 'debug';
import {
  type AiModelChatConfig,
  type AiModelReasoningConfig,
  type ExtendParamsType,
  pickReasoningConfig,
  resolvePreserveThinkingSetting,
  resolveReasoningEffortLevel,
  resolveReasoningEffortSettings,
} from 'model-bank';
import { ModelProvider } from 'model-bank/modelProvider';

import type {
  FrozenModelFacts,
  MediaCapabilities,
  ModelCardFacts,
  ModelParamsProviders,
  ModelParamsRequest,
  ResolvedModelExtendParamList,
  ResolvedModelParams,
} from './types';

const log = debug('mecha:modelParams');

const attempt = async <T>(
  label: string,
  run: () => Promise<T | null | undefined> | T | null | undefined,
): Promise<T | undefined> => {
  try {
    return (await run()) ?? undefined;
  } catch (error) {
    log('%s failed (non-fatal): %O', label, error);
    return undefined;
  }
};

const matchesModel = (card: ModelCardFacts, model: string) =>
  card.id === model || card.deploymentName === model;

/**
 * Agent config stores the number of history messages, excluding the current
 * turn. The runtime already carries the current user / tool turn, so without
 * the +1 a `historyCount` of 0 would truncate the current message too. An
 * unset value means no truncation at all.
 */
export const resolveHistoryCount = (historyCount?: number | null): number | undefined =>
  typeof historyCount === 'number' ? historyCount + 1 : undefined;

/**
 * Which extend params the model can consume for this user: the user's own
 * row (an explicit empty array opts out), else the provider's card, else the
 * canonical card matched by id across providers — aggregation providers may
 * serve a model without copying its origin `settings.extendParams`. The
 * reasoning effort control follows the same order, except that a user row
 * without its own control (a builtin model the user only toggled) inherits the
 * card's, so the card stays the single source of defaults.
 */
export const resolveModelExtendParamList = async (
  request: Pick<ModelParamsRequest, 'model' | 'provider'>,
  providers: ModelParamsProviders,
): Promise<ResolvedModelExtendParamList> => {
  const { model, provider } = request;
  const cards = providers.listModelCards();
  const modelCard = cards.find((card) => card.providerId === provider && matchesModel(card, model));
  // The origin card of the same model under another provider; aggregation
  // providers may serve it without copying its settings.
  const canonicalModelCard =
    cards.find((card) => card.providerId !== provider && matchesModel(card, model)) ??
    cards.find((card) => matchesModel(card, model));
  const userModelRow = await attempt('userModelRow', () =>
    providers.getUserModelRow?.(model, provider),
  );

  let modelExtendParams = userModelRow?.extendParams ?? undefined;
  // The levels follow the provider that serves the request: a provider card without its own
  // list keeps the defaults rather than inheriting a level another provider's upstream serves.
  // A user row declaring the control still takes its provider card's list (same upstream).
  let modelImageResolutions = modelCard?.imageResolutions ?? undefined;
  if (modelExtendParams === undefined) {
    modelExtendParams = modelCard?.extendParams ?? undefined;
    // A row or card that declares only an effort control has declared its controls: inheriting
    // another provider's `enableReasoning` would turn an unset preference into disabled thinking.
    if (
      (!modelExtendParams || modelExtendParams.length === 0) &&
      !userModelRow?.reasoningEffort &&
      !modelCard?.reasoningEffort
    ) {
      modelExtendParams = canonicalModelCard?.extendParams ?? undefined;
      modelImageResolutions = canonicalModelCard?.imageResolutions ?? undefined;
    }
  }

  const modelReasoningEffort = resolveReasoningEffortSettings(
    userModelRow?.reasoningEffort ?? modelCard?.reasoningEffort ?? undefined,
    // The own card first, so a user row without a default inherits the card's.
    [modelCard, ...cards.filter((card) => card !== modelCard && matchesModel(card, model))].map(
      (card) => card?.reasoningEffort ?? undefined,
    ),
  );

  return {
    canonicalModelCard,
    modelCard,
    modelExtendParams,
    modelHasReasoningControls:
      !!modelReasoningEffort || (modelExtendParams ?? []).includes('reasoningMode'),
    modelImageResolutions,
    modelReasoningEffort,
    userModelRow,
  };
};

/** The topic's reasoning pin, when it applies to this very model and agent. */
const resolveTopicReasoningPin = async (
  request: ModelParamsRequest,
  providers: ModelParamsProviders,
): Promise<AiModelReasoningConfig | undefined> => {
  const { model, provider, topicId } = request;
  const { findTopicReasoningPin } = providers;
  if (!topicId || !findTopicReasoningPin) return;

  const pin = await attempt('topicReasoningPin', () => findTopicReasoningPin(topicId));
  // An empty pin is a pin (the model defaults); a legacy topic without one
  // follows the user-level config until the user pins something.
  if (
    pin?.model === model &&
    pin.provider === provider &&
    (!pin.groupId || pin.agentId === request.agent.id) &&
    pin.reasoningConfig
  )
    return pin.reasoningConfig;
};

/**
 * The per-model chat settings that apply to this run, read only for models that
 * can consume them.
 *
 * Reasoning fields resolve as: topic pin → user-level model-instance config.
 * The pin only counts when the topic pinned exactly this model (a sub-agent
 * `modelOverride` or a stale snapshot must not leak another model's effort)
 * and, in a group topic, when it belongs to the agent that is answering.
 *
 * `preserveThinking` is never pinned: it always comes from the user-level
 * config, so a change reaches topics that already exist.
 */
const resolveModelChatConfig = async (
  request: ModelParamsRequest,
  providers: ModelParamsProviders,
  {
    modelExtendParams,
    modelHasReasoningControls,
  }: Pick<ResolvedModelExtendParamList, 'modelExtendParams' | 'modelHasReasoningControls'>,
): Promise<AiModelChatConfig | undefined> => {
  const declaresPreserveThinking = !!modelExtendParams?.includes('preserveThinking');
  const pin = modelHasReasoningControls
    ? await resolveTopicReasoningPin(request, providers)
    : undefined;
  const needsUserConfig = declaresPreserveThinking || (modelHasReasoningControls && !pin);
  const userConfig = needsUserConfig
    ? await attempt('modelReasoningConfig', () =>
        providers.getModelReasoningConfig?.(request.model, request.provider),
      )
    : undefined;
  if (!pin) return userConfig;

  const preserveThinking = declaresPreserveThinking ? userConfig?.preserveThinking : undefined;
  return {
    ...pickReasoningConfig(pin),
    ...(preserveThinking === undefined ? {} : { preserveThinking }),
  };
};

/**
 * Read every model fact of one run once, as plain data the host can freeze onto
 * the operation. Each later LLM attempt then resolves its parameters from that
 * snapshot via {@link createFrozenModelParamsProviders}, so a run sees one model
 * from its first step to its last: a card the user edits, a model row they
 * change or an effort they pick mid-run applies to the next turn, not to this
 * one, and no step pays for the lookups again.
 */
export const readFrozenModelFacts = async (
  request: ModelParamsRequest,
  providers: ModelParamsProviders,
): Promise<FrozenModelFacts> => {
  const { model, provider } = request;
  const {
    canonicalModelCard,
    modelCard,
    modelExtendParams,
    modelHasReasoningControls,
    modelReasoningEffort,
    userModelRow,
  } = await resolveModelExtendParamList(request, providers);
  const reasoningConfig = await resolveModelChatConfig(request, providers, {
    modelExtendParams,
    modelHasReasoningControls,
  });

  // Deployment-catalog providers (Azure, Volcengine Ark, Spark) address the
  // request model by the card's `config.deploymentName`, and the transport
  // resolves it from the frozen provider card. A user-configured alias
  // (`ai_models.config.deploymentName`) replaces the bundled one — otherwise
  // calls 404 wherever only the user's endpoint exists.
  const deploymentName = userModelRow?.deploymentName || modelCard?.deploymentName || undefined;
  // The effort control is frozen resolved, on the source that answers first
  // (the user row, else the own card): its spec or default may come from a
  // same-model card the snapshot does not keep (OpenRouter `openai/o3` takes
  // its spec from the Vercel AI Gateway card).
  const frozenUserModelRow =
    userModelRow?.reasoningEffort && modelReasoningEffort
      ? { ...userModelRow, reasoningEffort: modelReasoningEffort }
      : userModelRow;
  const cardReasoningEffort =
    !userModelRow?.reasoningEffort && modelReasoningEffort ? modelReasoningEffort : undefined;
  const cardOverrides = {
    ...(deploymentName ? { deploymentName } : {}),
    ...(cardReasoningEffort ? { reasoningEffort: cardReasoningEffort } : {}),
  };
  const mergedModelCard: ModelCardFacts | undefined = modelCard
    ? { ...modelCard, ...cardOverrides }
    : Object.keys(cardOverrides).length > 0
      ? // A custom model has no bundled card; freeze a minimal one for the
        // user's deployment alias and the inherited effort control.
        { ...cardOverrides, id: model, providerId: provider }
      : undefined;

  return {
    // Only the two cards the rules can match — the provider's own (with the
    // user's deployment alias merged over the bundled value) and the canonical
    // one of the same id elsewhere. The whole bank would not fit the state,
    // and nothing asks about another model (see the frozen providers).
    cards: [mergedModelCard, canonicalModelCard].filter(
      (card, index, all): card is ModelCardFacts => !!card && all.indexOf(card) === index,
    ),
    // Only the three flags the rules read: a host may hand over a fuller
    // abilities object, and the state pays for every key it keeps.
    mediaCapabilities: request.mediaCapabilities && {
      audio: request.mediaCapabilities.audio,
      video: request.mediaCapabilities.video,
      vision: request.mediaCapabilities.vision,
    },
    model,
    provider,
    reasoningConfig,
    userModelRow: frozenUserModelRow,
  };
};

/**
 * Answer the rules from a frozen snapshot: no model bank, no database, no topic
 * read. The topic-pin precedence was already applied when the facts were read,
 * so the pin provider stays absent and the frozen config answers directly.
 *
 * Only the frozen model is answered for. A capability question about any other
 * model (a compression model reusing this context) falls back to the rules' own
 * "no card" defaults, and a run whose attempt model differs should resolve live
 * instead of freezing the wrong row onto it.
 */
export const createFrozenModelParamsProviders = (facts: FrozenModelFacts): ModelParamsProviders => {
  const isFrozenModel = (model: string, provider: string) =>
    model === facts.model && provider === facts.provider;

  return {
    // Explicitly absent, so overlaying these onto a host's live providers cannot
    // reintroduce the topic read the snapshot already resolved.
    findTopicReasoningPin: undefined,
    getModelReasoningConfig: async (model, provider) =>
      isFrozenModel(model, provider) ? facts.reasoningConfig : undefined,
    getUserModelRow: async (model, provider) =>
      isFrozenModel(model, provider) ? facts.userModelRow : undefined,
    listModelCards: () => facts.cards,
  };
};

const isNonEmptyRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;

/**
 * Decide the model parameters of an LLM call from the agent's chat config,
 * the model's cards and the user's per-model settings. The rules — what a
 * model can consume, where reasoning effort comes from, when assistant
 * reasoning must be replayed, what capabilities the context may assume —
 * live here for every host; hosts only answer the lookups.
 */
export const resolveModelParams = async (
  request: ModelParamsRequest,
  providers: ModelParamsProviders,
): Promise<ResolvedModelParams> => {
  const { model, provider } = request;
  const chatConfig: LobeAgentChatConfig | undefined = request.agent.chatConfig ?? undefined;
  const extendParamList = await resolveModelExtendParamList(request, providers);
  const {
    canonicalModelCard,
    modelCard,
    modelExtendParams,
    modelHasReasoningControls,
    modelImageResolutions,
    modelReasoningEffort,
    userModelRow,
  } = extendParamList;

  const modelKnowledgeCutoff =
    modelCard?.knowledgeCutoff ??
    (provider === ModelProvider.LobeHub ? canonicalModelCard?.knowledgeCutoff : undefined) ??
    undefined;
  // A user-set display name wins, matching the client list merge.
  const modelDisplayName =
    userModelRow?.displayName ??
    modelCard?.displayName ??
    (provider === ModelProvider.LobeHub ? canonicalModelCard?.displayName : undefined) ??
    undefined;

  const modelChatConfig = await resolveModelChatConfig(request, providers, {
    modelExtendParams,
    modelHasReasoningControls,
  });

  const subAgentChatConfigOverride = request.agent.subAgentChatConfigOverride ?? undefined;
  const { preserveThinkingOverride } = request.agent;
  // The default needs the provider's own declaration (user row or card). Params inherited
  // from another provider's card say nothing about this upstream, and the settings page
  // shows no switch for them.
  const declaresPreserveThinking = !!(
    userModelRow?.extendParams ?? modelCard?.extendParams
  )?.includes('preserveThinking');
  const savedPreserveThinking = modelChatConfig?.preserveThinking;
  const preserveThinkingConfigured =
    preserveThinkingOverride === undefined
      ? declaresPreserveThinking
        ? resolvePreserveThinkingSetting(savedPreserveThinking, provider)
        : savedPreserveThinking
      : (preserveThinkingOverride ?? undefined);
  // A model with an effort control always resolves, so its card default is sent
  // even when nothing else is configured.
  const effectiveChatConfig: LobeAgentChatConfig | undefined =
    chatConfig || modelChatConfig || subAgentChatConfigOverride || modelReasoningEffort
      ? resolveEffectiveReasoningChatConfig({
          agentChatConfig: chatConfig ?? {},
          modelReasoningConfig: modelChatConfig,
          subAgentReasoningOverrides: subAgentChatConfigOverride,
        })
      : undefined;

  const modelSupportsPreserveThinkingFromCard =
    Array.isArray(modelExtendParams) && modelExtendParams.includes('preserveThinking');
  // Kimi K2.7+ Code has preserved thinking always active and cannot opt out.
  const kimiForcesPreserveThinking =
    (provider === 'moonshot' || provider === BRANDING_PROVIDER) &&
    isKimiAlwaysPreserveThinkingModel(model);
  // DeepSeek V4 / reasoner thinking models MUST replay the real assistant
  // reasoning: their Anthropic-compatible API rejects an assistant tool-call
  // turn whose thinking block is missing, and a placeholder block makes the
  // model answer inside its thinking. The only opt-out is a V4 model whose
  // thinking the user explicitly disabled; those flags are V4-specific and
  // must not suppress replay for the thinking-only `deepseek-reasoner`.
  const deepseekV4ThinkingDisabled =
    isDeepSeekV4FamilyModel(model) &&
    !!modelReasoningEffort?.controlsThinking &&
    resolveReasoningEffortLevel(modelReasoningEffort, effectiveChatConfig?.reasoningEffort) ===
      'none';
  const deepseekForcesPreserveThinking =
    isDeepSeekThinkingEligibleModel(model) && !deepseekV4ThinkingDisabled;
  // Meta always uses Responses with stateless encrypted reasoning replay; the
  // opaque continuation state must survive history building and tool loops
  // independently of the user's visible-thinking preference.
  const metaForcesPreserveThinking = provider === ModelProvider.Meta;
  const modelForcesPreserveThinking =
    kimiForcesPreserveThinking || deepseekForcesPreserveThinking || metaForcesPreserveThinking;
  const modelSupportsPreserveThinking =
    modelForcesPreserveThinking || modelSupportsPreserveThinkingFromCard;

  const shouldReplayAssistantReasoning =
    (modelForcesPreserveThinking || preserveThinkingConfigured === true) &&
    modelSupportsPreserveThinking;
  const preserveThinkingForPayload = modelForcesPreserveThinking
    ? true
    : modelSupportsPreserveThinking && typeof preserveThinkingConfigured === 'boolean'
      ? preserveThinkingConfigured
      : undefined;

  const resolvedModelExtendParams = effectiveChatConfig
    ? applyModelExtendParams({
        chatConfig: effectiveChatConfig,
        extendParams: modelExtendParams as ExtendParamsType[] | undefined,
        imageResolutions: modelImageResolutions,
        model,
        preserveThinking: preserveThinkingConfigured,
        reasoningEffort: modelReasoningEffort,
      })
    : undefined;
  const { searchDecision } = request;
  const enabledSearch =
    searchDecision?.enabledSearch && searchDecision.useModelSearch ? true : undefined;
  const resolvedExtendParams =
    resolvedModelExtendParams || enabledSearch
      ? { ...resolvedModelExtendParams, ...(enabledSearch && { enabledSearch }) }
      : undefined;

  const cards = providers.listModelCards();
  const findCard = (targetModel: string, targetProvider: string) =>
    cards.find((card) => card.providerId === targetProvider && matchesModel(card, targetModel));
  // A non-empty user abilities object replaces the card's abilities, explicit
  // false values included; media routing and context assembly must agree or
  // native attachments are discarded.
  const findMediaCapabilities = (
    targetModel: string,
    targetProvider: string,
  ): MediaCapabilities | undefined => {
    const isAttemptModel = targetModel === model && targetProvider === provider;
    if (isAttemptModel && request.mediaCapabilities) return request.mediaCapabilities;
    const userAbilities = isAttemptModel ? userModelRow?.abilities : undefined;
    if (isNonEmptyRecord(userAbilities)) {
      return {
        audio: userAbilities.audio === true,
        video: userAbilities.video === true,
        vision: userAbilities.vision === true,
      };
    }
    return (
      (
        findCard(targetModel, targetProvider) ??
        cards.find((card) => matchesModel(card, targetModel))
      )?.abilities ?? undefined
    );
  };

  return {
    ...extendParamList,
    capabilities: {
      isCanUseAudio: (m, p) => findMediaCapabilities(m, p)?.audio ?? false,
      // Unknown metadata means "assume function calling": a missing card is a
      // timing or custom-model gap, not a capability statement.
      isCanUseFC: (m, p) => findCard(m, p)?.abilities?.functionCall ?? true,
      isCanUseVideo: (m, p) => findMediaCapabilities(m, p)?.video ?? false,
      isCanUseVision: (m, p) => findMediaCapabilities(m, p)?.vision ?? false,
    },
    enableAgentMode: chatConfig
      ? normalizeAgentChatConfigMode(chatConfig).enableAgentMode
      : undefined,
    historyCount: resolveHistoryCount(chatConfig?.historyCount),
    modelDisplayName,
    modelKnowledgeCutoff,
    preserveThinkingForPayload,
    resolvedExtendParams,
    shouldReplayAssistantReasoning,
    stream: chatConfig?.enableStreaming !== false,
  };
};
