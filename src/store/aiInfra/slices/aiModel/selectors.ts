import {
  isPreserveThinkingConfigurable,
  resolvePreserveThinkingSetting,
} from '@lobechat/mecha/preserveThinking';
import type { AiProviderModelListItem } from 'model-bank';
import {
  AiModelSourceEnum,
  getChatCardImageResolutions,
  pickReasoningConfig,
  resolveChatImageResolutions,
  resolveReasoningEffortSettings,
} from 'model-bank/aiModel';

import { type AIProviderStoreState } from '@/store/aiInfra/initialState';
import { ModelSearchImplement } from '@/types/search';

import { modelReasoningConfigKey } from './initialState';

/**
 * The models of the provider whose settings page is open. The list is a
 * replica (`aiModelListMap[providerId]`); `activeAiProvider` is set by the
 * provider page loader, so it names the entry the UI is rendering.
 */
const activeProviderModelList = (s: AIProviderStoreState): AiProviderModelListItem[] =>
  (s.activeAiProvider ? s.aiModelListMap[s.activeAiProvider] : undefined) ?? [];

/** The models of one provider, by id — for callers that hold the id directly. */
const getAiProviderModelList = (providerId: string) => (s: AIProviderStoreState) =>
  s.aiModelListMap[providerId] ?? [];

const aiProviderChatModelListIds = (s: AIProviderStoreState) =>
  activeProviderModelList(s)
    .filter((item) => item.type === 'chat')
    .map((item) => item.id);
// List
const enabledAiProviderModelList = (s: AIProviderStoreState) =>
  activeProviderModelList(s).filter((item) => item.enabled);

const disabledAiProviderModelList = (s: AIProviderStoreState) =>
  activeProviderModelList(s).filter((item) => !item.enabled);

const filteredAiProviderModelList = (s: AIProviderStoreState) => {
  const keyword = s.modelSearchKeyword.toLowerCase().trim();

  return activeProviderModelList(s).filter(
    (model) =>
      model.id.toLowerCase().includes(keyword) ||
      model.displayName?.toLowerCase().includes(keyword),
  );
};

const totalAiProviderModelList = (s: AIProviderStoreState) => activeProviderModelList(s).length;

const isEmptyAiProviderModelList = (s: AIProviderStoreState) => totalAiProviderModelList(s) === 0;

const getModelCard = (model: string, provider: string) => (s: AIProviderStoreState) =>
  s.enabledAiModels?.find(
    (item) => item.id === model && (provider ? item.providerId === provider : true),
  ) || s.builtinAiModelList.find((item) => item.id === model && item.providerId === provider);

const hasRemoteModels = (s: AIProviderStoreState) =>
  activeProviderModelList(s).some((m) => m.source === AiModelSourceEnum.Remote);

const isModelEnabled = (id: string) => (s: AIProviderStoreState) =>
  enabledAiProviderModelList(s).some((i) => i.id === id);

const isModelLoading = (id: string) => (s: AIProviderStoreState) =>
  s.aiModelLoadingIds.includes(id);

const getAiModelById = (id: string) => (s: AIProviderStoreState) =>
  activeProviderModelList(s).find((i) => i.id === id);

const getEnabledModelById = (id: string, provider: string) => (s: AIProviderStoreState) =>
  s.enabledAiModels?.find((i) => i.id === id && (provider ? provider === i.providerId : true));

const isModelSupportToolUse = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.functionCall || false;
};

const isModelSupportFiles = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.files;
};

const isModelSupportVision = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.vision || false;
};

const isModelSupportVideo = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.video;
};

const isModelSupportAudio = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.audio || false;
};

const isModelSupportImageOutput = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.imageOutput || false;
};

const isModelSupportReasoning = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.abilities?.reasoning;
};

const isModelHasContextWindowToken =
  (id: string, provider: string) => (s: AIProviderStoreState) => {
    const model = getEnabledModelById(id, provider)(s);

    return typeof model?.contextWindowTokens === 'number';
  };

const modelContextWindowTokens = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.contextWindowTokens;
};

const modelCompressionThresholdRatio =
  (id: string, provider: string) => (s: AIProviderStoreState) =>
    getEnabledModelById(id, provider)(s)?.compressionThresholdRatio;

const modelExtendParams = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.settings?.extendParams;
};

/**
 * The levels the chat `imageResolution` control offers: the model's own card
 * `parameters.resolution`, the same list the runtime filters the sent value by.
 */
const modelChatImageResolutions = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const card =
    getEnabledModelById(id, provider)(s) ??
    s.builtinAiModelList.find((item) => item.id === id && item.providerId === provider);

  return resolveChatImageResolutions(card && getChatCardImageResolutions(card));
};

/**
 * The model's reasoning effort control: the selectable levels and the level it
 * runs at when the user picked none. Resolved in the same order as the runtime
 * (`resolveModelExtendParamList`): the enabled row (user settings merged over
 * the card), then the same model's bundled cards under other providers, so the
 * shown level is the sent level.
 */
const modelReasoningEffortSettings =
  (id: string, provider: string) => (s: AIProviderStoreState) => {
    const own = getEnabledModelById(id, provider)(s);
    const ownCard = s.builtinAiModelList.find(
      (item) => item.id === id && item.providerId === provider,
    );
    // Only bundled cards: the server resolves from them and the current provider's row alone, so
    // another provider's user-edited default would show a level the server never sends.
    const sameModel = s.builtinAiModelList.filter(
      (item) => item.id === id && item.providerId !== provider,
    );

    return resolveReasoningEffortSettings(
      own?.settings?.reasoningEffort ?? ownCard?.settings?.reasoningEffort,
      [ownCard, ...sameModel].map((item) => item?.settings?.reasoningEffort),
    );
  };

const isModelHasReasoningMode = (id: string, provider: string) => (s: AIProviderStoreState) =>
  !!modelExtendParams(id, provider)(s)?.includes('reasoningMode');

/**
 * Whether the model has a control covered by the user-level model-instance
 * reasoning config: an effort control or a reasoning mode.
 */
const isModelHasReasoningControls = (id: string, provider: string) => (s: AIProviderStoreState) =>
  !!modelReasoningEffortSettings(id, provider)(s) || isModelHasReasoningMode(id, provider)(s);

/** Whether the user can choose to send earlier reasoning back to the model. */
const isModelHasPreserveThinking = (id: string, provider: string) => (s: AIProviderStoreState) =>
  isPreserveThinkingConfigurable({
    extendParams: modelExtendParams(id, provider)(s),
    model: id,
    provider,
    reasoning: isModelSupportReasoning(id, provider)(s),
  });

/**
 * Whether the user can save any chat setting on this model instance
 * (`AiModelChatConfig`), i.e. whether its saved config is worth loading.
 */
const isModelHasChatConfig = (id: string, provider: string) => (s: AIProviderStoreState) =>
  isModelHasReasoningControls(id, provider)(s) || isModelHasPreserveThinking(id, provider)(s);

/**
 * The extend params an agent can set. `preserveThinking` is the user's setting
 * for the model, edited in the provider settings, so a ControlsForm never renders it.
 */
const modelAgentExtendParams = (id: string, provider: string) => (s: AIProviderStoreState) =>
  (modelExtendParams(id, provider)(s) ?? []).filter((param) => param !== 'preserveThinking');

/**
 * Whether the model exposes extend params beyond the reasoning controls. Those
 * are edited through the ChatInput Effort control (user-level model-instance
 * config), so surfaces rendering a ControlsForm with `hideReasoningParams`
 * must gate on this instead of `isModelHasExtendParams`, otherwise a
 * reasoning-only model shows an empty popover.
 */
const isModelHasNonReasoningExtendParams =
  (id: string, provider: string) => (s: AIProviderStoreState) =>
    modelAgentExtendParams(id, provider)(s).some((param) => param !== 'reasoningMode');

/**
 * The user's saved per-model-instance chat settings (personal scope).
 */
const modelReasoningConfig = (id: string, provider: string) => (s: AIProviderStoreState) =>
  s.modelReasoningConfigMap?.[modelReasoningConfigKey(provider, id)];

/**
 * What a new topic pins out of the saved config: the reasoning picks alone.
 * `preserveThinking` stays user-level so a change reaches existing topics.
 */
const modelReasoningPin = (id: string, provider: string) => (s: AIProviderStoreState) =>
  pickReasoningConfig(modelReasoningConfig(id, provider)(s));

/** The value a run uses: the saved choice, else the same default the server applies. */
const isModelPreserveThinkingEnabled =
  (id: string, provider: string) => (s: AIProviderStoreState) =>
    !!resolvePreserveThinkingSetting(
      modelReasoningConfig(id, provider)(s)?.preserveThinking,
      provider,
    );

/** On until the user turns it off, like the server applies it. */
const isModelDropMismatchedThinkingEnabled =
  (id: string, provider: string) => (s: AIProviderStoreState) =>
    modelReasoningConfig(id, provider)(s)?.dropMismatchedThinking !== false;

/**
 * Whether the replica holds a saved config for this model (the key is kept
 * even when nothing is saved) — confirmed by the server, or restored from the
 * local copy for display. Topic snapshots must not pin "model defaults" while
 * the real value is still in flight, so they run `ensureModelReasoningConfig`
 * (which confirms a restored-only value) and skip pinning until this is true.
 */
const isModelReasoningConfigLoaded = (id: string, provider: string) => (s: AIProviderStoreState) =>
  modelReasoningConfigKey(provider, id) in (s.modelReasoningConfigMap ?? {});

const isModelReasoningConfigUpdating =
  (id: string, provider: string) => (s: AIProviderStoreState) =>
    !!s.modelReasoningConfigUpdatingKeys?.includes(modelReasoningConfigKey(provider, id));

const modelDisabledParams = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.settings?.disabledParams;
};

/**
 * Whether the model has any control the ControlsForm renders: an extend param
 * or a reasoning effort control.
 */
const isModelHasExtendParams = (id: string, provider: string) => (s: AIProviderStoreState) =>
  modelAgentExtendParams(id, provider)(s).length > 0 ||
  !!modelReasoningEffortSettings(id, provider)(s);

const modelBuiltinSearchImpl = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const model = getEnabledModelById(id, provider)(s);

  return model?.settings?.searchImpl;
};

const isModelHasBuiltinSearch = (id: string, provider: string) => (s: AIProviderStoreState) => {
  const searchImpl = modelBuiltinSearchImpl(id, provider)(s);

  return !!searchImpl;
};

const isModelBuiltinSearchInternal =
  (id: string, provider: string) =>
  (s: AIProviderStoreState): boolean => {
    const searchImpl = modelBuiltinSearchImpl(id, provider)(s);

    return searchImpl === ModelSearchImplement.Internal;
  };

const isModelHasBuiltinSearchConfig =
  (id: string, provider: string) => (s: AIProviderStoreState) => {
    const searchImpl = modelBuiltinSearchImpl(id, provider)(s);

    return (
      !!searchImpl &&
      [ModelSearchImplement.Tool, ModelSearchImplement.Params].includes(
        searchImpl as ModelSearchImplement,
      )
    );
  };

export const aiModelSelectors = {
  aiProviderChatModelListIds,
  disabledAiProviderModelList,
  enabledAiProviderModelList,
  filteredAiProviderModelList,
  getAiModelById,
  getAiProviderModelList,
  getEnabledModelById,
  getModelCard,
  hasRemoteModels,
  isEmptyAiProviderModelList,
  isModelBuiltinSearchInternal,
  isModelEnabled,
  isModelHasBuiltinSearch,
  isModelHasBuiltinSearchConfig,
  isModelHasContextWindowToken,
  isModelHasChatConfig,
  isModelHasExtendParams,
  isModelHasNonReasoningExtendParams,
  isModelHasPreserveThinking,
  isModelHasReasoningControls,
  isModelHasReasoningMode,
  isModelPreserveThinkingEnabled,
  isModelLoading,
  isModelDropMismatchedThinkingEnabled,
  isModelReasoningConfigLoaded,
  isModelReasoningConfigUpdating,
  isModelSupportAudio,
  isModelSupportFiles,
  isModelSupportImageOutput,
  isModelSupportReasoning,
  isModelSupportToolUse,
  isModelSupportVideo,
  isModelSupportVision,
  modelBuiltinSearchImpl,
  modelChatImageResolutions,
  modelCompressionThresholdRatio,
  modelContextWindowTokens,
  modelDisabledParams,
  modelExtendParams,
  modelReasoningConfig,
  modelReasoningPin,
  modelReasoningEffortSettings,
  totalAiProviderModelList,
};
