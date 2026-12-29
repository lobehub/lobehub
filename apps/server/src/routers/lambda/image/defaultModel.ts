import type { AiProviderRuntimeState } from 'model-bank';
import { isAiModelVisible } from 'model-bank/aiModel';

import type { EnabledImageProviderModels } from '@/utils/defaultImageModel';

export const resolveMaxReferenceImages = (model: { parameters?: unknown }): number | undefined => {
  const parameters = model.parameters as Record<string, unknown> | undefined;
  if (!parameters) return undefined;

  const imageUrls = parameters.imageUrls as { maxCount?: unknown } | undefined;
  if (imageUrls) return typeof imageUrls.maxCount === 'number' ? imageUrls.maxCount : undefined;
  return 'imageUrl' in parameters ? 1 : 0;
};

/**
 * Server counterpart of the client store's `enabledImageModelList`: enabled image providers with
 * their enabled, visible image models, in the same order the image page lists them. Expects a
 * user-scoped runtime state so models hidden from the user are already removed.
 */
export const buildEnabledImageProviderModels = (
  state: Pick<AiProviderRuntimeState, 'enabledAiModels' | 'enabledImageAiProviders'>,
): EnabledImageProviderModels[] =>
  state.enabledImageAiProviders.map((provider) => ({
    children: state.enabledAiModels
      .filter(
        (model) =>
          model.providerId === provider.id && model.type === 'image' && isAiModelVisible(model),
      )
      .map((model) => {
        const maxReferenceImages = resolveMaxReferenceImages(model);
        return maxReferenceImages === undefined
          ? { id: model.id }
          : { id: model.id, maxReferenceImages };
      }),
    id: provider.id,
  }));
