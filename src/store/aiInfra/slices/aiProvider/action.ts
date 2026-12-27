import { getModelPropertyWithFallback } from '@lobechat/model-runtime/getModelPropertyWithFallback';
import { resolveImageSinglePrice } from '@lobechat/model-runtime/resolveImageSinglePrice';
import { resolveVideoSinglePrice } from '@lobechat/model-runtime/resolveVideoSinglePrice';
import { isUndefined, omitBy, uniqBy } from 'es-toolkit/compat';
import type {
  AiFullModelCard,
  BuiltinModelIdentifier,
  EnabledAiModel,
  LobeDefaultAiModelListItem,
  ModelAbilities,
  ModelParamsSchema,
  Pricing,
} from 'model-bank';
import { isAiModelVisible } from 'model-bank/aiModel';
import { useLayoutEffect } from 'react';

import {
  arrayEntity,
  createReplicaSlice,
  recordLens,
  type ReplicaLens,
  type ReplicaSyncResult,
} from '@/libs/replica';
import { aiProviderService } from '@/services/aiProvider';
import { type AiInfraStore } from '@/store/aiInfra/store';
import { type StoreSetter } from '@/store/types';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';
import {
  type AiProviderDetailItem,
  type AiProviderListItem,
  type AiProviderRuntimeState,
  type AiProviderSortMap,
  type CreateAiProviderParams,
  type EnabledProvider,
  type UpdateAiProviderConfigParams,
  type UpdateAiProviderParams,
} from '@/types/aiProvider';
import { AiProviderSourceEnum } from '@/types/aiProvider';
import { filterEnabledProvidersByModelType, filterHiddenBuiltinModels } from '@/utils/aiProvider';
import { setNamespace } from '@/utils/storeDebug';

import { initialAIModelState } from '../aiModel/initialState';
import {
  AI_PROVIDER_LIST_KEY,
  aiProviderDetailResource,
  aiProviderListResource,
  type AiProviderRuntimeStateParams,
  aiProviderRuntimeStateResource,
  type AiProviderRuntimeStateView,
} from './projection';

const n = setNamespace('aiInfra/aiProvider');

/** The provider list has one entry per scope; its params carry no filters. */
const AI_PROVIDER_LIST_PARAMS = {} as Record<string, never>;

export { filterEnabledProvidersByModelType, filterHiddenBuiltinModels } from '@/utils/aiProvider';

interface UserScopedBuiltinModelState {
  builtinAiModelList: LobeDefaultAiModelListItem[];
  enabledAiModels: EnabledAiModel[];
  hiddenBuiltinModels?: BuiltinModelIdentifier[];
}

/**
 * Applies a user-scoped hidden-model policy to complete client-side model caches.
 * A new server can explicitly mark the policy unresolved; older servers omit the marker and keep
 * using the client default blocklist for backward compatibility.
 */
export const resolveUserScopedBuiltinModelState = (
  allBuiltinAiModels: LobeDefaultAiModelListItem[],
  runtimeState: AiProviderRuntimeState,
  defaultHiddenBuiltinModels: BuiltinModelIdentifier[] | undefined,
): UserScopedBuiltinModelState => {
  if (runtimeState.hiddenBuiltinModelsResolved === false) {
    return {
      builtinAiModelList: [],
      enabledAiModels: [],
      hiddenBuiltinModels: undefined,
    };
  }

  const hiddenBuiltinModels = runtimeState.hiddenBuiltinModels ?? defaultHiddenBuiltinModels;

  return {
    builtinAiModelList: filterHiddenBuiltinModels(allBuiltinAiModels, hiddenBuiltinModels),
    enabledAiModels: filterHiddenBuiltinModels(runtimeState.enabledAiModels, hiddenBuiltinModels),
    hiddenBuiltinModels,
  };
};

export type ProviderModelListItem = {
  abilities: ModelAbilities;
  approximatePricePerImage?: number;
  approximatePricePerVideo?: number;
  contextWindowTokens?: number;
  description?: string;
  descriptionLocales?: Partial<Record<string, string>>;
  displayName: string;
  id: string;
  knowledgeCutoff?: string;
  parameters?: ModelParamsSchema;
  pricePerImage?: number;
  pricePerVideo?: number;
  pricing?: Pricing;
  releasedAt?: string;
};

type ModelNormalizer = (model: EnabledAiModel) => Promise<ProviderModelListItem>;

const getModelProperty = async <T>(
  model: EnabledAiModel,
  propertyName: keyof AiFullModelCard,
): Promise<T | undefined> => {
  const inlineValue = (model as Partial<AiFullModelCard>)[propertyName];
  if (inlineValue !== undefined) return inlineValue as T;

  return getModelPropertyWithFallback<T | undefined>(model.id, propertyName, model.providerId);
};

/**
 * Reads per-locale descriptions from the same source as `description`, so translations never
 * pair with English copy from another card. Inline metadata skips the fallback config load.
 */
const getDescriptionLocales = async (
  model: EnabledAiModel,
  description?: string,
): Promise<Partial<Record<string, string>> | undefined> => {
  if (!description) return undefined;

  const inline = model as Partial<AiFullModelCard>;
  if (inline.description !== undefined) return inline.descriptionLocales;

  return getModelPropertyWithFallback<Partial<Record<string, string>> | undefined>(
    model.id,
    'descriptionLocales',
    model.providerId,
  );
};

const hasParameters = (parameters?: object) => !!parameters && Object.keys(parameters).length > 0;

/** Only image, video and music models reach here, so `parameters` is a generation schema. */
const resolveModelParameters = async (
  model: EnabledAiModel,
): Promise<ModelParamsSchema | undefined> => {
  // The `parameters` DB column defaults to `{}`, and enabling a model never
  // populates it. An empty object is truthy, so a naive truthy check would skip
  // the fallback and leave required fields (e.g. `prompt`) missing, which later
  // fails schema validation. Treat an empty object as "no inline parameters".
  if (hasParameters(model.parameters)) return model.parameters as ModelParamsSchema;

  return getModelPropertyWithFallback<ModelParamsSchema | undefined>(
    model.id,
    'parameters',
    model.providerId,
  );
};

const dedupeById = (models: ProviderModelListItem[]) => uniqBy(models, 'id');

const createProviderModelCollector = (
  type: EnabledAiModel['type'],
  normalizer: ModelNormalizer,
) => {
  return async (enabledAiModels: EnabledAiModel[], providerId: string) => {
    const filteredModels = enabledAiModels.filter(
      (model) => model.providerId === providerId && model.type === type && isAiModelVisible(model),
    );

    if (!filteredModels.length) return [];

    const normalized = await Promise.all(filteredModels.map((model) => normalizer(model)));
    return dedupeById(normalized);
  };
};

export const normalizeChatModel = async (model: EnabledAiModel): Promise<ProviderModelListItem> => {
  const [description, knowledgeCutoff, pricing] = await Promise.all([
    getModelProperty<string>(model, 'description'),
    getModelProperty<string>(model, 'knowledgeCutoff'),
    getModelProperty<Pricing>(model, 'pricing'),
  ]);
  const descriptionLocales = await getDescriptionLocales(model, description);

  return {
    abilities: (model.abilities || {}) as ModelAbilities,
    contextWindowTokens: model.contextWindowTokens,
    displayName: model.displayName ?? '',
    id: model.id,
    releasedAt: model.releasedAt,
    ...(description && { description }),
    ...(descriptionLocales && { descriptionLocales }),
    ...(knowledgeCutoff && { knowledgeCutoff }),
    ...(pricing && { pricing }),
  };
};

/**
 * Normalizes an enabled embedding model for provider model selectors.
 *
 * Use when:
 * - Building model assignment dropdown options for embedding-specific tasks
 *
 * Expects:
 * - A visible enabled model with `type: "embedding"` from model-bank/runtime state
 *
 * Returns:
 * - A provider-list item compatible with {@link EnabledProviderWithModels}
 */
export const normalizeEmbeddingModel = async (
  model: EnabledAiModel,
): Promise<ProviderModelListItem> => {
  const [description, knowledgeCutoff, pricing] = await Promise.all([
    getModelProperty<string>(model, 'description'),
    getModelProperty<string>(model, 'knowledgeCutoff'),
    getModelProperty<Pricing>(model, 'pricing'),
  ]);
  const descriptionLocales = await getDescriptionLocales(model, description);

  return {
    abilities: (model.abilities || {}) as ModelAbilities,
    contextWindowTokens: model.contextWindowTokens,
    displayName: model.displayName ?? '',
    id: model.id,
    releasedAt: model.releasedAt,
    ...(description && { description }),
    ...(descriptionLocales && { descriptionLocales }),
    ...(knowledgeCutoff && { knowledgeCutoff }),
    ...(pricing && { pricing }),
  };
};

export const normalizeImageModel = async (
  model: EnabledAiModel,
): Promise<ProviderModelListItem> => {
  const [parameters, pricing, description] = await Promise.all([
    resolveModelParameters(model),
    getModelProperty<Pricing>(model, 'pricing'),
    getModelProperty<string>(model, 'description'),
  ]);
  const descriptionLocales = await getDescriptionLocales(model, description);

  const { price, approximatePrice } = resolveImageSinglePrice(pricing);

  return {
    abilities: (model.abilities || {}) as ModelAbilities,
    contextWindowTokens: model.contextWindowTokens,
    displayName: model.displayName ?? '',
    id: model.id,
    releasedAt: model.releasedAt,
    ...(parameters && { parameters }),
    ...(description && { description }),
    ...(descriptionLocales && { descriptionLocales }),
    ...(pricing && { pricing }),
    ...(typeof approximatePrice === 'number' && { approximatePricePerImage: approximatePrice }),
    ...(typeof price === 'number' && { pricePerImage: price }),
  };
};

export const normalizeVideoModel = async (
  model: EnabledAiModel,
): Promise<ProviderModelListItem> => {
  const [parameters, pricing, description] = await Promise.all([
    resolveModelParameters(model),
    getModelProperty<Pricing>(model, 'pricing'),
    getModelProperty<string>(model, 'description'),
  ]);
  const descriptionLocales = await getDescriptionLocales(model, description);

  const { approximatePrice } = resolveVideoSinglePrice(pricing);

  return {
    abilities: (model.abilities || {}) as ModelAbilities,
    contextWindowTokens: model.contextWindowTokens,
    displayName: model.displayName ?? '',
    id: model.id,
    releasedAt: model.releasedAt,
    ...(parameters && { parameters }),
    ...(description && { description }),
    ...(descriptionLocales && { descriptionLocales }),
    ...(pricing && { pricing }),
    ...(typeof approximatePrice === 'number' && { approximatePricePerVideo: approximatePrice }),
  };
};

export const getChatModelList = createProviderModelCollector('chat', async (model) =>
  normalizeChatModel(model),
);

export const getEmbeddingModelList = createProviderModelCollector(
  'embedding',
  normalizeEmbeddingModel,
);

export const getAsrModelList = createProviderModelCollector('asr', normalizeEmbeddingModel);

export const getImageModelList = createProviderModelCollector('image', normalizeImageModel);

export const getVideoModelList = createProviderModelCollector('video', normalizeVideoModel);

/**
 * Normalizes an enabled text-to-music model: the creation page reads `parameters` to decide
 * which inputs to show and `outputsPerRequest` to tell how many songs one request returns.
 */
export const normalizeMusicModel = async (
  model: EnabledAiModel,
): Promise<ProviderModelListItem> => {
  const [parameters, pricing, description, outputsPerRequest] = await Promise.all([
    resolveModelParameters(model),
    getModelProperty<Pricing>(model, 'pricing'),
    getModelProperty<string>(model, 'description'),
    getModelProperty<number>(model, 'outputsPerRequest'),
  ]);
  const descriptionLocales = await getDescriptionLocales(model, description);

  return {
    abilities: (model.abilities || {}) as ModelAbilities,
    contextWindowTokens: model.contextWindowTokens,
    displayName: model.displayName ?? '',
    id: model.id,
    releasedAt: model.releasedAt,
    ...(parameters && { parameters }),
    ...(description && { description }),
    ...(descriptionLocales && { descriptionLocales }),
    ...(pricing && { pricing }),
    ...(typeof outputsPerRequest === 'number' && { outputsPerRequest }),
  };
};

export const getMusicModelList = createProviderModelCollector('text2music', normalizeMusicModel);

const buildProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
  collector: (
    enabledAiModels: EnabledAiModel[],
    providerId: string,
  ) => Promise<ProviderModelListItem[]>,
) => {
  return Promise.all(
    providers.map(async (provider) => ({
      ...provider,
      children: await collector(enabledAiModels, provider.id),
      name: provider.name || provider.id,
    })),
  );
};

/**
 * Build image provider model lists with proper async handling
 */
const buildImageProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getImageModelList);

/**
 * Build chat provider model lists with proper async handling
 */
const buildChatProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getChatModelList);

/**
 * Build embedding provider model lists with proper async handling
 */
const buildEmbeddingProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getEmbeddingModelList);

/**
 * Build speech-to-text provider model lists with proper async handling
 */
const buildAsrProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getAsrModelList);

/**
 * Build video provider model lists with proper async handling
 */
const buildVideoProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getVideoModelList);

/**
 * Build text-to-music provider model lists with proper async handling
 */
const buildMusicProviderModelLists = async (
  providers: EnabledProvider[],
  enabledAiModels: EnabledAiModel[],
) => buildProviderModelLists(providers, enabledAiModels, getMusicModelList);

/**
 * Derives the runtime state from the server rows plus the bundled model bank —
 * the exact body of the old runtime-state `useClientDataSWR` fetcher, extracted
 * so the replica resource can own the sync. `isLogin` separates the signed-in
 * entry (server-backed) from the signed-out one (bundled defaults only).
 */
const fetchAiProviderRuntimeState = async (
  isLogin: boolean,
): Promise<AiProviderRuntimeStateView> => {
  const [{ loadDefaultHiddenBuiltinModels, loadModels }, { getDefaultModelProviderList }] =
    await Promise.all([
      import('@/business/client/model-bank/loadModels'),
      import('model-bank/modelProviders'),
    ]);
  const [allBuiltinAiModels, defaultHiddenBuiltinModels] = await Promise.all([
    loadModels(),
    loadDefaultHiddenBuiltinModels(),
  ]);

  if (isLogin) {
    const data = await aiProviderService.getAiProviderRuntimeState();
    const { builtinAiModelList, enabledAiModels, hiddenBuiltinModels } =
      resolveUserScopedBuiltinModelState(allBuiltinAiModels, data, defaultHiddenBuiltinModels);

    const enabledChatAiProviders = filterEnabledProvidersByModelType(
      data.enabledChatAiProviders,
      enabledAiModels,
      'chat',
    );
    const enabledEmbeddingAiProviders = filterEnabledProvidersByModelType(
      data.enabledAiProviders,
      enabledAiModels,
      'embedding',
    );
    const enabledAsrAiProviders = filterEnabledProvidersByModelType(
      data.enabledAiProviders,
      enabledAiModels,
      'asr',
    );
    const enabledImageAiProviders = filterEnabledProvidersByModelType(
      data.enabledImageAiProviders,
      enabledAiModels,
      'image',
    );
    const enabledVideoAiProviders = filterEnabledProvidersByModelType(
      data.enabledVideoAiProviders,
      enabledAiModels,
      'video',
    );
    const enabledMusicAiProviders = filterEnabledProvidersByModelType(
      data.enabledAiProviders,
      enabledAiModels,
      'text2music',
    );

    // Build model lists with proper async handling
    const [
      enabledChatModelList,
      enabledEmbeddingModelList,
      enabledAsrModelList,
      enabledImageModelList,
      enabledVideoModelList,
      enabledMusicModelList,
    ] = await Promise.all([
      buildChatProviderModelLists(enabledChatAiProviders, enabledAiModels),
      buildEmbeddingProviderModelLists(enabledEmbeddingAiProviders, enabledAiModels),
      buildAsrProviderModelLists(enabledAsrAiProviders, enabledAiModels),
      buildImageProviderModelLists(enabledImageAiProviders, enabledAiModels),
      buildVideoProviderModelLists(enabledVideoAiProviders, enabledAiModels),
      buildMusicProviderModelLists(enabledMusicAiProviders, enabledAiModels),
    ]);

    return {
      ...data,
      builtinAiModelList,
      enabledAiModels,
      enabledAsrModelList,
      enabledChatAiProviders,
      enabledChatModelList,
      enabledEmbeddingModelList,
      enabledImageAiProviders,
      enabledImageModelList,
      enabledMusicModelList,
      enabledVideoAiProviders,
      enabledVideoModelList,
      hiddenBuiltinModels,
    };
  }

  const builtinAiModelList = filterHiddenBuiltinModels(
    allBuiltinAiModels,
    defaultHiddenBuiltinModels,
  );
  const enabledAiProviders: EnabledProvider[] = getDefaultModelProviderList()
    .filter((provider) => provider.enabled)
    .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

  const enabledChatAiProviders = enabledAiProviders.filter((provider) => {
    return builtinAiModelList.some(
      (model) => model.providerId === provider.id && model.type === 'chat',
    );
  });

  const enabledImageAiProviders = enabledAiProviders
    .filter((provider) => {
      return builtinAiModelList.some(
        (model) => model.providerId === provider.id && model.type === 'image',
      );
    })
    .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

  const enabledVideoAiProviders = enabledAiProviders
    .filter((provider) => {
      return builtinAiModelList.some(
        (model) => model.providerId === provider.id && model.type === 'video',
      );
    })
    .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

  const enabledEmbeddingAiProviders = enabledAiProviders
    .filter((provider) => {
      return builtinAiModelList.some(
        (model) => model.providerId === provider.id && model.type === 'embedding',
      );
    })
    .map((item) => ({ id: item.id, name: item.name, source: AiProviderSourceEnum.Builtin }));

  // Build model lists for non-login state as well
  const enabledAiModels = builtinAiModelList.filter((m) => m.enabled);
  const enabledAsrAiProviders = filterEnabledProvidersByModelType(
    enabledAiProviders,
    enabledAiModels,
    'asr',
  );
  const enabledMusicAiProviders = filterEnabledProvidersByModelType(
    enabledAiProviders,
    enabledAiModels,
    'text2music',
  );
  const [
    enabledChatModelList,
    enabledEmbeddingModelList,
    enabledAsrModelList,
    enabledImageModelList,
    enabledVideoModelList,
    enabledMusicModelList,
  ] = await Promise.all([
    buildChatProviderModelLists(enabledChatAiProviders, enabledAiModels),
    buildEmbeddingProviderModelLists(enabledEmbeddingAiProviders, enabledAiModels),
    buildAsrProviderModelLists(enabledAsrAiProviders, enabledAiModels),
    buildImageProviderModelLists(enabledImageAiProviders, enabledAiModels),
    buildVideoProviderModelLists(enabledVideoAiProviders, enabledAiModels),
    buildMusicProviderModelLists(enabledMusicAiProviders, enabledAiModels),
  ]);

  return {
    builtinAiModelList,
    enabledAiModels,
    enabledAiProviders,
    enabledAsrModelList,
    enabledChatAiProviders,
    enabledChatModelList,
    enabledEmbeddingModelList,
    enabledImageAiProviders,
    enabledImageModelList,
    enabledMusicModelList,
    enabledVideoAiProviders,
    enabledVideoModelList,
    hiddenBuiltinModels: defaultHiddenBuiltinModels,
    // without a server there is no routing layer, so no redirects exist
    modelRedirects: {},
    providerBindingAgentTypes: {},
    runtimeConfig: {},
  };
};

/**
 * The provider list keeps its flat shape (`aiProviderList` + `initAiProviderList`)
 * where existing readers expect it; `initAiProviderList` is what distinguishes
 * "loaded, possibly empty" from "not loaded yet", which a bare array cannot.
 * Memory-only resources (`detail` / `runtimeState`) never persist, so they do
 * not need a lens.
 */
const aiProviderListLens: ReplicaLens<AiInfraStore, AiProviderListItem[]> = {
  clear: () => ({ aiProviderList: [], initAiProviderList: false }),
  get: (state) => (state.initAiProviderList ? state.aiProviderList : undefined),
  set: (_state, _key, data) =>
    data === undefined
      ? { aiProviderList: [], initAiProviderList: false }
      : { aiProviderList: data, initAiProviderList: true },
};

/**
 * Projects a confirmed runtime-state value onto the flat fields the many
 * existing selectors read. `enabled*` stays derived here rather than becoming a
 * selector over the entry map, so no reader has to change.
 *
 * The saved reasoning configs are the one field not written here: they belong to
 * the aiModel replica, which seeds them through `seedModelReasoningConfigs` (see
 * the `runtimeState` effects) so a storage hydration cannot repaint an older row
 * over this server snapshot.
 */
const projectRuntimeState = (data: AiProviderRuntimeStateView): Partial<AiInfraStore> => ({
  aiProviderRuntimeConfig: data.runtimeConfig,
  builtinAiModelList: data.builtinAiModelList,
  enabledAiModels: data.enabledAiModels,
  enabledAiProviders: data.enabledAiProviders,
  enabledAsrModelList: data.enabledAsrModelList || [],
  enabledChatModelList: data.enabledChatModelList || [],
  enabledEmbeddingModelList: data.enabledEmbeddingModelList || [],
  enabledImageModelList: data.enabledImageModelList || [],
  enabledMusicModelList: data.enabledMusicModelList || [],
  enabledVideoModelList: data.enabledVideoModelList || [],
  hiddenBuiltinModels: data.hiddenBuiltinModels,
  isInitAiProviderRuntimeState: true,
  modelRedirects: data.modelRedirects,
  providerBindingAgentTypes: data.providerBindingAgentTypes ?? {},
});

const projectRuntimeStateDisplay = (
  state: AiInfraStore,
  data: AiProviderRuntimeStateView,
): Partial<AiInfraStore> =>
  state.isInitAiProviderRuntimeState
    ? {}
    : {
        enabledAiModels: data.enabledAiModels,
        enabledAiProviders: data.enabledAiProviders,
        enabledAsrModelList: data.enabledAsrModelList || [],
        enabledChatModelList: data.enabledChatModelList || [],
        enabledEmbeddingModelList: data.enabledEmbeddingModelList || [],
        enabledImageModelList: data.enabledImageModelList || [],
        enabledMusicModelList: data.enabledMusicModelList || [],
        enabledVideoModelList: data.enabledVideoModelList || [],
        modelRedirects: data.modelRedirects,
        providerBindingAgentTypes: data.providerBindingAgentTypes ?? {},
      };

const aiProviderRuntimeStateLens: ReplicaLens<AiInfraStore, AiProviderRuntimeStateView> = {
  clear: () => ({
    aiProviderRuntimeConfig: {},
    aiProviderRuntimeStateMap: {},
    builtinAiModelList: initialAIModelState.builtinAiModelList,
    enabledAiModels: undefined,
    enabledAiProviders: undefined,
    enabledAsrModelList: [],
    enabledChatModelList: [],
    enabledEmbeddingModelList: [],
    enabledImageModelList: [],
    enabledMusicModelList: [],
    enabledVideoModelList: [],
    hiddenBuiltinModels: undefined,
    isInitAiProviderRuntimeState: false,
    modelRedirects: undefined,
    providerBindingAgentTypes: {},
  }),
  get: (state, key) => state.aiProviderRuntimeStateMap[key],
  keys: (state) => Object.keys(state.aiProviderRuntimeStateMap),
  set: (state, key, data) => {
    const next = { ...state.aiProviderRuntimeStateMap };
    if (data === undefined) delete next[key];
    else next[key] = data;

    // A removed entry only drops the map row; the flat projection is left to
    // the next confirmed value (or the scope `clear`).
    if (data === undefined) return { aiProviderRuntimeStateMap: next };

    return {
      aiProviderRuntimeStateMap: next,
      ...(data.isDisplaySnapshot
        ? projectRuntimeStateDisplay(state, data)
        : projectRuntimeState(data)),
    };
  },
};

type Setter = StoreSetter<AiInfraStore>;
export const createAiProviderSlice = (set: Setter, get: () => AiInfraStore, _api?: unknown) =>
  new AiProviderActionImpl(set, get, _api);

export class AiProviderActionImpl {
  readonly #detail;
  readonly #get: () => AiInfraStore;
  readonly #list;
  readonly #runtimeState;
  readonly #set: Setter;

  constructor(set: Setter, get: () => AiInfraStore, _api?: unknown) {
    void _api;
    this.#set = set;
    this.#get = get;
    this.#list = createReplicaSlice(aiProviderListResource, {
      actionPrefix: n('list'),
      entity: arrayEntity<AiProviderListItem>((item) => item.id),
      fetcher: () => aiProviderService.getAiProviderList(),
      get,
      set,
      stateKey: 'aiProviderListReplica',
      view: aiProviderListLens,
    });
    this.#detail = createReplicaSlice(aiProviderDetailResource, {
      actionPrefix: n('detail'),
      get,
      set,
      stateKey: 'aiProviderDetailReplica',
      view: recordLens<AiInfraStore, AiProviderDetailItem>('aiProviderDetailMap'),
    });
    this.#runtimeState = createReplicaSlice(aiProviderRuntimeStateResource, {
      actionPrefix: n('runtimeState'),
      // The runtime state carries the complete saved reasoning-config snapshot.
      // Seeding it through the aiModel replica keeps those values *confirmed*
      // entries, so a storage hydration that resolves after this response can no
      // longer repaint an older persisted row over the server's value.
      effects: {
        onApplied: (data) => {
          if (data.isDisplaySnapshot || !data.modelReasoningConfigs) return;

          get().seedModelReasoningConfigs(data.modelReasoningConfigs, data.enabledAiModels);
        },
      },
      fetcher: (params) => fetchAiProviderRuntimeState(params.isLogin),
      get,
      set,
      stateKey: 'aiProviderRuntimeStateReplica',
      view: aiProviderRuntimeStateLens,
    });
  }

  createNewAiProvider = async (params: CreateAiProviderParams): Promise<void> => {
    await aiProviderService.createAiProvider({ ...params, source: AiProviderSourceEnum.Custom });
    await this.#get().refreshAiProviderList();
  };

  deleteAiProvider = async (id: string): Promise<void> => {
    await aiProviderService.deleteAiProvider(id);

    // Drop the cached detail (a deleted provider must not stay readable from the
    // in-memory entry map) and the persisted list row, so a failed refresh or a
    // reload cannot paint the deleted provider again.
    this.#detail.remove(id);
    this.#list.removeEntity(id);
    await this.#get().refreshAiProviderList();
  };

  internal_toggleAiProviderConfigUpdating = (id: string, loading: boolean): void => {
    this.#set(
      (state) => {
        if (loading)
          return { aiProviderConfigUpdatingIds: [...state.aiProviderConfigUpdatingIds, id] };

        return {
          aiProviderConfigUpdatingIds: state.aiProviderConfigUpdatingIds.filter((i) => i !== id),
        };
      },
      false,
      'toggleAiProviderLoading',
    );
  };

  internal_toggleAiProviderLoading = (id: string, loading: boolean): void => {
    this.#set(
      (state) => {
        if (loading) return { aiProviderLoadingIds: [...state.aiProviderLoadingIds, id] };

        return { aiProviderLoadingIds: state.aiProviderLoadingIds.filter((i) => i !== id) };
      },
      false,
      'toggleAiProviderLoading',
    );
  };

  refreshAiProviderDetail = async (): Promise<void> => {
    const active = this.#get().activeAiProvider;
    if (active) await this.#detail.revalidate(active);
    await this.#get().refreshAiProviderRuntimeState();
  };

  refreshAiProviderList = async (): Promise<void> => {
    await this.#list.revalidate(AI_PROVIDER_LIST_KEY);
    await this.#get().refreshAiProviderRuntimeState();
  };

  refreshAiProviderRuntimeState = async (): Promise<void> => {
    // Revalidate every entry of the resource in scope: only the entry whose
    // hook is mounted has a live query, and the other is left to its next mount.
    await this.#runtimeState.revalidate();
  };

  /**
   * Resolve once the aiProvider runtime-state (the enabled-model list + model
   * abilities) has loaded, so callers can decide function-calling / tool
   * capability from *real* data instead of guessing while it's still hydrating.
   *
   * No-op when already loaded. Otherwise it triggers/awaits the (usually already
   * in-flight) fetch, bounded by `timeoutMs` so a slow or blocked request — e.g.
   * one still gated behind an unresolved auth session — never holds up the
   * caller indefinitely; it then proceeds on whatever state is available.
   */
  ensureAiProviderRuntimeStateReady = async (timeoutMs = 3000): Promise<void> => {
    if (this.#get().isInitAiProviderRuntimeState) return;

    await Promise.race([
      this.#get()
        .refreshAiProviderRuntimeState()
        .catch(() => undefined),
      new Promise<void>((resolve) => {
        setTimeout(resolve, timeoutMs);
      }),
    ]);
  };

  removeAiProvider = async (id: string): Promise<void> => {
    await aiProviderService.deleteAiProvider(id);
    this.#detail.remove(id);
    this.#list.removeEntity(id);
    await this.#get().refreshAiProviderList();
  };

  toggleProviderEnabled = async (id: string, enabled: boolean): Promise<void> => {
    this.#get().internal_toggleAiProviderLoading(id, true);
    await aiProviderService.toggleProviderEnabled(id, enabled);

    // The server confirmed the toggle: write it to the list (memory and the
    // persisted projection, which holds no credentials) before the refresh, so
    // the switch does not wait for the round trip and a failed refresh cannot
    // leave a reload painting the old enabled state.
    this.#list.update(AI_PROVIDER_LIST_KEY, (items) =>
      items?.map((item) => (item.id === id ? { ...item, enabled } : item)),
    );

    await this.#get().refreshAiProviderList();

    this.#get().internal_toggleAiProviderLoading(id, false);
  };

  updateAiProvider = async (id: string, value: UpdateAiProviderParams): Promise<void> => {
    this.#get().internal_toggleAiProviderLoading(id, true);
    await aiProviderService.updateAiProvider(id, value);
    await this.#get().refreshAiProviderList();
    await this.#get().refreshAiProviderDetail();

    this.#get().internal_toggleAiProviderLoading(id, false);
  };

  updateAiProviderConfig = async (
    id: string,
    value: UpdateAiProviderConfigParams,
  ): Promise<void> => {
    this.#get().internal_toggleAiProviderConfigUpdating(id, true);
    try {
      await aiProviderService.updateAiProviderConfig(id, value);

      // Immediately update local state for instant UI feedback. This is a
      // transient overlay on the memory-only detail view and on the projected
      // runtime config: `refreshAiProviderDetail` revalidates both right after,
      // and the fresh server value (which the engine folds in) replaces it.
      this.#set(
        (state) => {
          const currentRuntimeConfig = state.aiProviderRuntimeConfig[id];
          const currentDetailConfig = state.aiProviderDetailMap[id];

          const updates: Partial<typeof currentRuntimeConfig> = {};
          const detailUpdates: Partial<typeof currentDetailConfig> = {};

          // Update fetchOnClient if changed
          if (typeof value.fetchOnClient !== 'undefined') {
            // Convert null to undefined to match the interface definition
            const fetchOnClientValue =
              value.fetchOnClient === null ? undefined : value.fetchOnClient;
            updates.fetchOnClient = fetchOnClientValue;
            detailUpdates.fetchOnClient = fetchOnClientValue;
          }

          // Update the config switches that were sent
          const configUpdates = omitBy(value.config, isUndefined);
          if (Object.keys(configUpdates).length > 0 && currentRuntimeConfig?.config) {
            updates.config = { ...currentRuntimeConfig.config, ...configUpdates };
          }

          return {
            // Update detail map for form display
            aiProviderDetailMap:
              currentDetailConfig && Object.keys(detailUpdates).length > 0
                ? {
                    ...state.aiProviderDetailMap,
                    [id]: {
                      ...currentDetailConfig,
                      ...detailUpdates,
                    },
                  }
                : state.aiProviderDetailMap,
            // Update runtime config for selectors
            aiProviderRuntimeConfig:
              currentRuntimeConfig && Object.keys(updates).length > 0
                ? {
                    ...state.aiProviderRuntimeConfig,
                    [id]: {
                      ...currentRuntimeConfig,
                      ...updates,
                    },
                  }
                : state.aiProviderRuntimeConfig,
          };
        },
        false,
        'updateAiProviderConfig/syncChanges',
      );

      await this.#get().refreshAiProviderDetail();
    } finally {
      this.#get().internal_toggleAiProviderConfigUpdating(id, false);
    }
  };

  updateAiProviderSort = async (items: AiProviderSortMap[]): Promise<void> => {
    await aiProviderService.updateAiProviderOrder(items);
    await this.#get().refreshAiProviderList();
  };

  /**
   * Fetches one provider detail into `aiProviderDetailMap[id]` and adopts it as
   * the active provider. Read the value with
   * `aiProviderSelectors.providerDetailById(id)`.
   */
  useFetchAiProviderItem = (id: string): ReplicaSyncResult => {
    // The routed provider becomes active as soon as the route changes, not when
    // its detail request succeeds: the model-list selectors and the model
    // toggle/delete actions key on `activeAiProvider`, so waiting for the detail
    // would keep showing (and writing to) the previous provider's models while
    // the request is in flight, or forever if it fails. A layout effect commits
    // the switch before paint.
    useLayoutEffect(() => {
      if (!id || this.#get().activeAiProvider === id) return;

      this.#set({ activeAiProvider: id }, false, n('detail/activate'));
    }, [id]);

    return this.#detail.useSync(id || null, {
      onSuccess: (data) => {
        // The server no longer has this id: drop the cached row so the detail
        // page renders "not found" instead of a stale provider.
        if (!data) {
          this.#detail.remove(id);
          return;
        }
        this.#set({ activeAiProvider: id }, false, n('detail/active'));
      },
    });
  };

  /**
   * Fetches the provider list (the singleton entry of the active scope). Read
   * the rows from `aiProviderList`; `initAiProviderList` flips once the entry is
   * confirmed (or hydrated), which is what gates the loading skeleton.
   */
  useFetchAiProviderList = (opts?: { enabled?: boolean }): ReplicaSyncResult => {
    return this.#list.useSync(AI_PROVIDER_LIST_PARAMS, { enabled: opts?.enabled !== false });
  };

  /**
   * Fetches the derived runtime state. Only the entry matching the current login
   * state is fetched; the flat `enabled*` / `aiProviderRuntimeConfig` fields are
   * projected from the confirmed value by the slice lens.
   */
  useFetchAiProviderRuntimeState = (
    isLoginOnInit: boolean | undefined,
    isSyncActive?: boolean,
  ): ReplicaSyncResult => {
    void isSyncActive;
    const isLogin = isLoginOnInit;
    const isAuthLoaded = useUserStore(authSelectors.isLoaded);
    // Only fetch when auth is loaded and login status is explicitly defined (true or false)
    // Prevents unnecessary requests when login state is null/undefined
    const shouldFetch = isAuthLoaded && isLogin !== null && isLogin !== undefined;
    const params: AiProviderRuntimeStateParams | null = shouldFetch ? { isLogin: !!isLogin } : null;

    return this.#runtimeState.useSync(params, { enabled: shouldFetch });
  };
}

export type AiProviderAction = Pick<AiProviderActionImpl, keyof AiProviderActionImpl>;
