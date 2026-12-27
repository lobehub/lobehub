import type {
  BuiltinServerRuntimeOutput,
  BuiltinToolContext,
  BuiltinToolResult,
} from '@lobechat/types';
import { BaseExecutor } from '@lobechat/types';
import type { AiModelForSelect, AiProviderModelListItem, ModelParamsSchema } from 'model-bank';

import { isBusinessRoutedImageModel } from '@/business/client/isBusinessRoutedImageModel';
import { aiModelService } from '@/services/aiModel';
import { aiProviderService } from '@/services/aiProvider';
import { generationService } from '@/services/generation';
import { generationTopicService } from '@/services/generationTopic';
import { imageService } from '@/services/image';
import { getAgentStoreState } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { aiProviderSelectors, getAiInfraStoreState } from '@/store/aiInfra';
import { filterHiddenProviderModels } from '@/utils/aiProvider';

import { ImageGenerationExecutionRuntime } from '../../ExecutionRuntime';
import { ImageGenerationManifest } from '../../manifest';
import type {
  GenerateImageParams,
  GetImageGenerationStatusParams,
  GetImageModelParametersParams,
  ImageGenerationModelSummary,
  ImageGenerationProviderModels,
  ListImageModelsParams,
} from '../../types';
import { ImageGenerationApiName } from '../../types';

const normalizeStoreModel = (model: AiModelForSelect): ImageGenerationModelSummary => ({
  approximatePricePerImage: model.approximatePricePerImage,
  description: model.description,
  displayName: model.displayName,
  id: model.id,
  parameters: model.parameters,
  pricePerImage: model.pricePerImage,
  pricing: model.pricing,
  releasedAt: model.releasedAt,
});

const normalizeRawModel = (model: AiProviderModelListItem): ImageGenerationModelSummary => ({
  description: model.description,
  displayName: model.displayName,
  id: model.id,
  // Listed with `type: 'image'`, so `parameters` is the image schema, not a chat card's.
  parameters: model.parameters as ModelParamsSchema | undefined,
  pricing: model.pricing,
  releasedAt: model.releasedAt,
});

const toLimitedProviders = (
  providers: ImageGenerationProviderModels[],
  limit: number,
): ImageGenerationProviderModels[] =>
  providers.map((provider) => ({ ...provider, models: provider.models.slice(0, limit) }));

const createClientImageGenerationRuntime = (topicVisibility?: 'private' | 'public') => {
  return new ImageGenerationExecutionRuntime({
    createGenerationTopic: (type, title) =>
      generationTopicService.createTopic(type, topicVisibility, title),
    createImage: (payload) => imageService.createImage(payload),
    getGenerationStatus: async ({ asyncTaskId, generationId }) => {
      const result = await generationService.getGenerationStatus(generationId, asyncTaskId);
      return {
        ...result,
        asyncTaskId,
        generationId,
      };
    },
    isServerRoutedModel: isBusinessRoutedImageModel,
    listImageModels: async ({ provider, limit }) => {
      const storeProviders = aiProviderSelectors.enabledImageModelList(getAiInfraStoreState());
      const filteredStoreProviders = provider
        ? storeProviders.filter((item) => item.id === provider)
        : storeProviders;

      const mappedStoreProviders: ImageGenerationProviderModels[] = filteredStoreProviders
        .map((item) => ({
          id: item.id,
          models: item.children.map(normalizeStoreModel),
          name: item.name,
        }))
        .filter((item) => item.models.length > 0);

      if (mappedStoreProviders.length > 0) {
        const providers = toLimitedProviders(mappedStoreProviders, limit);
        return {
          providers,
          totalModels: providers.reduce((sum, item) => sum + item.models.length, 0),
        };
      }

      const runtimeState = await aiProviderService.getAiProviderRuntimeState();
      let hiddenBuiltinModels = runtimeState.hiddenBuiltinModels;

      if (runtimeState.hiddenBuiltinModelsResolved !== false && hiddenBuiltinModels === undefined) {
        const { loadDefaultHiddenBuiltinModels } =
          await import('@/business/client/model-bank/loadModels');
        hiddenBuiltinModels = await loadDefaultHiddenBuiltinModels();
      }

      if (hiddenBuiltinModels === undefined) {
        return { providers: [], totalModels: 0 };
      }

      const enabledProviders = provider
        ? runtimeState.enabledImageAiProviders.filter((item) => item.id === provider)
        : runtimeState.enabledImageAiProviders;

      const providers = await Promise.all(
        enabledProviders.map(async (item) => {
          /**
           * Hidden models must be removed before applying the caller's limit so they do not
           * consume result slots while the store-backed model list is still hydrating.
           */
          const hasHiddenModels = hiddenBuiltinModels.some((model) => model.providerId === item.id);
          const models = await aiModelService.getAiProviderModelList(item.id, {
            enabled: true,
            limit: hasHiddenModels ? undefined : limit,
            type: 'image',
          });
          const visibleModels = filterHiddenProviderModels(models, item.id, hiddenBuiltinModels);
          const limitedModels =
            typeof limit === 'number' ? visibleModels.slice(0, limit) : visibleModels;

          return {
            id: item.id,
            models: limitedModels.map(normalizeRawModel),
            name: item.name || item.id,
          };
        }),
      );

      const nonEmptyProviders = providers.filter((item) => item.models.length > 0);
      return {
        providers: nonEmptyProviders,
        totalModels: nonEmptyProviders.reduce((sum, item) => sum + item.models.length, 0),
      };
    },
  });
};

class ImageGenerationExecutor extends BaseExecutor<typeof ImageGenerationApiName> {
  readonly identifier = ImageGenerationManifest.identifier;
  protected readonly apiEnum = ImageGenerationApiName;

  private runtime = createClientImageGenerationRuntime();

  private toResult(output: BuiltinServerRuntimeOutput): BuiltinToolResult {
    const errorMessage =
      typeof output.error?.message === 'string' ? output.error.message : undefined;
    const content = output.content || errorMessage || 'Tool execution failed';

    if (!output.success) {
      return {
        content,
        error: output.error
          ? { body: output.error, message: errorMessage ?? content, type: 'PluginServerError' }
          : undefined,
        state: output.state,
        ...(output.stop && { stop: true }),
        success: false,
      };
    }

    return { content, state: output.state, ...(output.stop && { stop: true }), success: true };
  }

  listImageModels = async (params: ListImageModelsParams): Promise<BuiltinToolResult> =>
    this.toResult(await this.runtime.listImageModels(params));

  getImageModelParameters = async (
    params: GetImageModelParametersParams,
  ): Promise<BuiltinToolResult> =>
    this.toResult(await this.runtime.getImageModelParameters(params));

  generateImage = async (
    params: GenerateImageParams,
    ctx?: BuiltinToolContext,
  ): Promise<BuiltinToolResult> => {
    const topicVisibility = ctx?.agentId
      ? agentByIdSelectors.getAgentById(ctx.agentId)(getAgentStoreState())?.visibility
      : undefined;
    const runtime = createClientImageGenerationRuntime(topicVisibility);

    return this.toResult(await runtime.generateImage(params, { signal: ctx?.signal }));
  };

  getImageGenerationStatus = async (
    params: GetImageGenerationStatusParams,
  ): Promise<BuiltinToolResult> =>
    this.toResult(await this.runtime.getImageGenerationStatus(params));
}

export const imageGenerationExecutor = new ImageGenerationExecutor();
