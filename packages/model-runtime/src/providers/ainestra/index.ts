import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface AinestraModelCard {
  id: string;
  object?: string;
  owned_by?: string;
}

export const params = {
  baseURL: 'https://api.ainestracloud.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_AINESTRA_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: AinestraModelCard[] = modelsPage.data || [];
    return processMultiProviderModelList(modelList, 'ainestra');
  },
  provider: ModelProvider.Ainestra,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeAinestraAI = createOpenAICompatibleRuntime(params);
