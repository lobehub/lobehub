import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface UncensoredLabsModelCard {
  context_length?: number;
  id: string;
  max_output_tokens?: number;
  name?: string;
}

export const params = {
  baseURL: 'https://uncensoredlabs.dev/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_UNCENSOREDLABS_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: UncensoredLabsModelCard[] = modelsPage.data || [];

    return await processMultiProviderModelList(rawList, 'uncensoredlabs');
  },
  provider: ModelProvider.UncensoredLabs,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeUncensoredLabsAI = createOpenAICompatibleRuntime(params);
