import type { ImageGenerationModelSummary } from '@lobechat/builtin-tool-image-generation';
import { ImageGenerationIdentifier } from '@lobechat/builtin-tool-image-generation';
import { ImageGenerationExecutionRuntime } from '@lobechat/builtin-tool-image-generation/executionRuntime';
import { BRANDING_PROVIDER } from '@lobechat/business-const';
import type { AiFullModelCard, ModelParamsSchema } from 'model-bank';

import { isBusinessRoutedImageModel } from '@/business/server/image-generation/resolveImageModel';
import { aiModelRouter } from '@/server/routers/lambda/aiModel';
import { aiProviderRouter } from '@/server/routers/lambda/aiProvider';
import { generationRouter } from '@/server/routers/lambda/generation';
import { generationTopicRouter } from '@/server/routers/lambda/generationTopic';
import { imageRouter } from '@/server/routers/lambda/image';
import { filterHiddenProviderModels } from '@/utils/aiProvider';

import { generationToolContext, listVisitorGenerationModels } from './generationTool';
import { type ServerRuntimeRegistration } from './types';

const normalizeModel = (model: AiFullModelCard): ImageGenerationModelSummary => ({
  description: model.description,
  displayName: model.displayName,
  id: model.id,
  // Listed with `type: 'image'`, so `parameters` is the image schema, not a chat card's.
  parameters: model.parameters as ModelParamsSchema | undefined,
  pricing: model.pricing,
  releasedAt: model.releasedAt,
});

export const imageGenerationRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId) {
      throw new Error('userId is required for Image Generation tool execution');
    }

    const { callerContext, visibility, visitor } = generationToolContext(context, 'image');
    const aiModelCaller = visitor ? undefined : aiModelRouter.createCaller(callerContext);
    const aiProviderCaller = visitor ? undefined : aiProviderRouter.createCaller(callerContext);
    const generationCaller = generationRouter.createCaller(callerContext);
    const generationTopicCaller = generationTopicRouter.createCaller(callerContext);
    const imageCaller = imageRouter.createCaller(callerContext);

    return new ImageGenerationExecutionRuntime({
      createGenerationTopic: (type, title) =>
        generationTopicCaller.createTopic({ title, type, ...visibility }),
      createImage: (payload) =>
        imageCaller.createImage(visitor ? { ...payload, provider: BRANDING_PROVIDER } : payload),
      getGenerationStatus: async ({ asyncTaskId, generationId }) => {
        const result = await generationCaller.getGenerationStatus({ asyncTaskId, generationId });
        return {
          ...result,
          asyncTaskId,
          generationId,
        };
      },
      isServerRoutedModel: isBusinessRoutedImageModel,
      stopOnTerminalAccountError: context.acceptsImageToolErrorCard === true,
      listImageModels: async ({ provider, limit }) => {
        if (visitor)
          return listVisitorGenerationModels(
            visitor.visitorUserId,
            'image',
            { provider, limit },
            normalizeModel,
          );
        if (!aiProviderCaller || !aiModelCaller) throw new Error('Missing model caller');
        const runtimeState = await aiProviderCaller.getAiProviderRuntimeState({});
        const enabledProviders = provider
          ? runtimeState.enabledImageAiProviders.filter((item) => item.id === provider)
          : runtimeState.enabledImageAiProviders;
        const providers = await Promise.all(
          enabledProviders.map(async (item) => {
            /**
             * Hidden models must be removed before applying the caller's limit, otherwise they
             * consume result slots and can make a provider appear empty despite later visible models.
             */
            const hasHiddenModels = runtimeState.hiddenBuiltinModels?.some(
              (model) => model.providerId === item.id,
            );
            const models = await aiModelCaller.getAiProviderModelList({
              enabled: true,
              id: item.id,
              limit: hasHiddenModels ? undefined : limit,
              type: 'image',
            });
            const visibleModels = filterHiddenProviderModels(
              models,
              item.id,
              runtimeState.hiddenBuiltinModels,
            );
            const limitedModels =
              typeof limit === 'number' ? visibleModels.slice(0, limit) : visibleModels;

            return {
              id: item.id,
              models: limitedModels.map(normalizeModel),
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
  },
  identifier: ImageGenerationIdentifier,
};
