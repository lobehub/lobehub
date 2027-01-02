import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { AgentRuntimeErrorType } from '../../types/error';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface BrocodingModelCard {
  id: string;
  object?: string;
  owned_by?: string;
}

export const params = {
  baseURL: 'https://brocod.ing/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_BROCODING_CHAT_COMPLETION === '1',
  },
  errorType: {
    bizError: AgentRuntimeErrorType.ProviderBizError,
    invalidAPIKey: AgentRuntimeErrorType.InvalidProviderAPIKey,
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: BrocodingModelCard[] = modelsPage.data || [];

    return await processMultiProviderModelList(modelList, 'brocoding');
  },
  provider: ModelProvider.Brocoding,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeBrocodingAI = createOpenAICompatibleRuntime(params);
