import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface OrvadoModelCard {
  id: string;
}

export const ORVADO_BASE_URL = 'https://orvado.dev/v1';

export const params = {
  baseURL: ORVADO_BASE_URL,
  debug: {
    chatCompletion: () => process.env.DEBUG_ORVADO_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: OrvadoModelCard[] };
    const modelList = (modelsPage.data ?? []).map((model) => ({ id: model.id }));

    return processMultiProviderModelList(modelList, 'orvado');
  },
  provider: ModelProvider.Orvado,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeOrvadoAI = createOpenAICompatibleRuntime(params);
