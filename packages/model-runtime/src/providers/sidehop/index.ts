import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface SidehopModelCard {
  endpoint?: string;
  id: string;
}

export const params = {
  baseURL: 'https://api.sidehop.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_SIDEHOP_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: SidehopModelCard[] = modelsPage.data || [];

    // The decisions model is served on /v1/decisions, not chat completions.
    const chatModels = rawList.filter(
      (model) => !model.endpoint || model.endpoint === '/v1/chat/completions',
    );

    return processMultiProviderModelList(
      chatModels.map((model) => ({ id: model.id })),
      'sidehop',
    );
  },
  provider: ModelProvider.Sidehop,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeSidehopAI = createOpenAICompatibleRuntime(params);
