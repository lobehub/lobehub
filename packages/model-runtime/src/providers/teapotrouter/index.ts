import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface TeapotRouterModelCard {
  id: string;
}

export const params = {
  baseURL: 'https://api.teapotrouter.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_TEAPOTROUTER_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: TeapotRouterModelCard[] = modelsPage.data;

    return processMultiProviderModelList(modelList, ModelProvider.TeapotRouter);
  },
  provider: ModelProvider.TeapotRouter,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeTeapotRouterAI = createOpenAICompatibleRuntime(params);
