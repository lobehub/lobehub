import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface IteraComputeModelCard {
  context_window?: number | null;
  id: string;
  max_output_tokens?: number | null;
  model_disclosure?: {
    model_parameters?: {
      features?: {
        json_mode?: boolean;
        reasoning?: boolean;
        tools?: boolean;
        vision?: boolean;
      };
    };
  };
  object?: string;
  owned_by?: string;
  pricing?: {
    cache_write?: number | string | null;
    cached_input?: number | string | null;
    input?: number | string | null;
    output?: number | string | null;
    unit?: string;
  };
  reasoning?: {
    supported?: boolean;
  };
}

const parseRate = (value: number | string | null | undefined): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
};

export const mapIteraComputeModel = (model: IteraComputeModelCard) => {
  const features = model.model_disclosure?.model_parameters?.features;
  const input = parseRate(model.pricing?.input);
  const output = parseRate(model.pricing?.output);
  const cachedInput = parseRate(model.pricing?.cached_input);
  const writeCacheInput = parseRate(model.pricing?.cache_write);
  const hasPricing = input !== undefined && output !== undefined;

  return {
    id: model.id,
    ...(typeof model.context_window === 'number' && { contextWindowTokens: model.context_window }),
    ...(typeof model.max_output_tokens === 'number' && { maxOutput: model.max_output_tokens }),
    ...(features?.tools !== undefined && { functionCall: features.tools }),
    ...(features?.vision !== undefined && { vision: features.vision }),
    ...((features?.reasoning !== undefined || model.reasoning?.supported !== undefined) && {
      reasoning: Boolean(features?.reasoning || model.reasoning?.supported),
    }),
    ...(hasPricing && {
      pricing: {
        input,
        output,
        ...(cachedInput !== undefined && { cachedInput }),
        ...(writeCacheInput !== undefined && { writeCacheInput }),
      },
    }),
  };
};

export const params = {
  baseURL: 'https://api.iteracompute.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_ITERACOMPUTE_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: IteraComputeModelCard[] = Array.isArray(modelsPage?.data) ? modelsPage.data : [];

    // Only expose token-priced chat models (skip video/audio/image-only entries without token pricing)
    const modelList = rawList
      .filter((m) => m?.id && parseRate(m.pricing?.input) !== undefined && parseRate(m.pricing?.output) !== undefined)
      .map(mapIteraComputeModel);

    return await processMultiProviderModelList(modelList, 'iteracompute');
  },
  provider: ModelProvider.IteraCompute,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeIteraComputeAI = createOpenAICompatibleRuntime(params);
