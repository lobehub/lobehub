import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface WowRouterModelCard {
  context_length?: number;
  description?: string;
  id: string;
  max_output?: number;
  name?: string;
  object: string;
  owned_by: string;
  pricing?: {
    completion?: string;
    input_cache_read?: string;
    input_cache_write?: string;
    prompt?: string;
  };
}

// WowRouter pricing is USD per token; model cards use USD per 1M tokens.
const perMillion = (perToken?: string) => {
  if (perToken === undefined) return undefined;
  const value = Number(perToken);
  return Number.isFinite(value) ? value * 1_000_000 : undefined;
};

export const params = {
  baseURL: 'https://api.wowrouter.org/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_WOWROUTER_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: WowRouterModelCard[] = modelsPage.data || [];

    const formattedModels = modelList.map((model) => ({
      contextWindowTokens: model.context_length,
      description: model.description,
      displayName: model.name || model.id,
      id: model.id,
      maxOutput: model.max_output,
      pricing: {
        cachedInput: perMillion(model.pricing?.input_cache_read),
        input: perMillion(model.pricing?.prompt),
        output: perMillion(model.pricing?.completion),
        writeCacheInput: perMillion(model.pricing?.input_cache_write),
      },
    }));

    return processMultiProviderModelList(formattedModels, 'wowrouter');
  },
  provider: ModelProvider.WowRouter,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeWowRouterAI = createOpenAICompatibleRuntime(params);
