import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface NodecodeModelCard {
  context_length?: number | null;
  id: string;
  kind?: string;
  max_output_tokens?: number | null;
  name?: string;
  object: string;
  owned_by: string;
  pricing?: {
    cached_input_per_million?: number;
    input_per_million?: number;
    output_per_million?: number;
  };
}

export const params = {
  baseURL: 'https://api.nodecode.ai/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_NODECODE_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: NodecodeModelCard[] = modelsPage.data || [];

    const formattedModels = modelList
      .filter((model) => model.kind !== 'image')
      .map((model) => ({
        contextWindowTokens: model.context_length ?? undefined,
        displayName: model.name || model.id,
        id: model.id,
        maxOutput: model.max_output_tokens ?? undefined,
        pricing: model.pricing
          ? {
              cachedInput: model.pricing.cached_input_per_million,
              input: model.pricing.input_per_million,
              output: model.pricing.output_per_million,
            }
          : undefined,
      }));

    return processMultiProviderModelList(formattedModels, 'nodecode');
  },
  provider: ModelProvider.Nodecode,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeNodecodeAI = createOpenAICompatibleRuntime(params);
