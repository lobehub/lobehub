import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface InferenceNetModelCard {
  context_length?: number;
  id: string;
  input_modalities?: string[];
  max_completion_tokens?: number;
  max_output_tokens?: number;
  name?: string;
  pricing?: {
    completion?: number | string;
    input_cache_read?: number | string;
    prompt?: number | string;
  };
  reasoning_efforts?: string[] | null;
  supports_tools?: boolean;
}

const parseRatePerMillion = (value: number | string | undefined): number | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return Number((parsed * 1_000_000).toPrecision(12));
};

export const params = {
  baseURL: 'https://api.inference.net/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_INFERENCENET_CHAT_COMPLETION === '1',
    responses: () => process.env.DEBUG_INFERENCENET_RESPONSES === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: InferenceNetModelCard[] = Array.isArray(modelsPage?.data) ? modelsPage.data : [];

    const standardList = rawList
      .filter((model) => !!model?.id)
      .map((model) => {
        const input = parseRatePerMillion(model.pricing?.prompt);
        const output = parseRatePerMillion(model.pricing?.completion);
        const cachedInput = parseRatePerMillion(model.pricing?.input_cache_read);

        const pricing =
          input !== undefined || output !== undefined || cachedInput !== undefined
            ? {
                ...(cachedInput !== undefined ? { cachedInput } : {}),
                ...(input !== undefined ? { input } : {}),
                ...(output !== undefined ? { output } : {}),
              }
            : undefined;

        return {
          ...(model.context_length ? { contextWindowTokens: model.context_length } : {}),
          ...(model.name ? { displayName: model.name } : {}),
          ...(typeof model.supports_tools === 'boolean'
            ? { functionCall: model.supports_tools }
            : {}),
          id: model.id,
          ...(model.max_output_tokens || model.max_completion_tokens
            ? { maxOutput: model.max_output_tokens ?? model.max_completion_tokens }
            : {}),
          ...(pricing ? { pricing } : {}),
          ...(model.reasoning_efforts !== undefined
            ? {
                reasoning:
                  Array.isArray(model.reasoning_efforts) && model.reasoning_efforts.length > 0,
              }
            : {}),
          ...(Array.isArray(model.input_modalities)
            ? { vision: model.input_modalities.includes('image') }
            : {}),
        };
      });

    return processMultiProviderModelList(standardList, 'inferencenet');
  },
  provider: ModelProvider.InferenceNet,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeInferenceNetAI = createOpenAICompatibleRuntime(params);
