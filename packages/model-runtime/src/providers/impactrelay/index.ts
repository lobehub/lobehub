import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

/**
 * One entry of `GET https://api.impact-relay.com/v1/models`. Besides the OpenAI
 * fields, each model carries its limits, capabilities and USD prices per 1M tokens.
 */
export interface ImpactRelayModelCard {
  capabilities?: string[];
  context_length?: number;
  display_name?: string;
  id: string;
  max_output_tokens?: number;
  owned_by?: string;
  pricing?: {
    cache_write?: number;
    cached_input?: number;
    input?: number;
    output?: number;
  };
}

export const formatImpactRelayModel = (model: ImpactRelayModelCard) => {
  const capabilities = model.capabilities;
  // A list without capabilities says nothing about them: leave them to model-bank.
  const has = (capability: string) =>
    capabilities ? capabilities.includes(capability) : undefined;

  return {
    contextWindowTokens: model.context_length,
    displayName: model.display_name,
    functionCall: has('tools'),
    id: model.id,
    maxOutput: model.max_output_tokens,
    pricing: model.pricing
      ? {
          cachedInput: model.pricing.cached_input,
          input: model.pricing.input,
          output: model.pricing.output,
          writeCacheInput: model.pricing.cache_write,
        }
      : undefined,
    reasoning: has('reasoning'),
    vision: has('vision'),
  };
};

export const params = {
  baseURL: 'https://api.impact-relay.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_IMPACTRELAY_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: ImpactRelayModelCard[] = modelsPage.data || [];

    return await processMultiProviderModelList(
      rawList.map((model) => formatImpactRelayModel(model)),
      'impactrelay',
    );
  },
  provider: ModelProvider.ImpactRelay,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeImpactRelayAI = createOpenAICompatibleRuntime(params);
