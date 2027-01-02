import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

/** One entry of Scrokroad's GET /v1/models: the OpenAI fields plus a `scrokroad` metadata object. */
export interface ScrokroadModelCard {
  display_name?: string;
  id: string;
  owned_by?: string;
  scrokroad?: {
    context_window?: number;
    display_name?: string;
    max_output_tokens?: number;
    pricing?: {
      cached_input_per_mtok_usd?: string;
      input_per_mtok_usd?: string;
      output_per_mtok_usd?: string;
    };
    supports_reasoning?: boolean;
    supports_tools?: boolean;
  };
}

/** USD per 1M tokens, given by the API as a decimal string. */
const perMTokens = (value?: string) => {
  if (value === undefined) return undefined;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export const params = {
  baseURL: 'https://api.scrokroad.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_SCROKROAD_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: ScrokroadModelCard[] = modelsPage.data || [];

    // Map the API's own metadata onto the model card before the generic keyword inference runs,
    // so tool calling and reasoning are right for model ids the keyword lists do not know.
    const formattedModels = modelList.map((model) => {
      const meta = model.scrokroad ?? {};
      return {
        contextWindowTokens: meta.context_window,
        displayName: meta.display_name ?? model.display_name,
        functionCall: meta.supports_tools,
        id: model.id,
        maxOutput: meta.max_output_tokens,
        owned_by: model.owned_by,
        pricing: {
          cachedInput: perMTokens(meta.pricing?.cached_input_per_mtok_usd),
          input: perMTokens(meta.pricing?.input_per_mtok_usd),
          output: perMTokens(meta.pricing?.output_per_mtok_usd),
        },
        reasoning: meta.supports_reasoning,
      };
    });

    return processMultiProviderModelList(formattedModels, 'scrokroad');
  },
  provider: ModelProvider.Scrokroad,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeScrokroadAI = createOpenAICompatibleRuntime(params);
