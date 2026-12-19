import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface BullModelListItem {
  display_name?: string;
  id: string;
  owned_by?: string;
}

export const params = {
  baseURL: 'https://api.bullmodel.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_BULLMODEL_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: BullModelListItem[] = modelsPage.data || [];

    const formattedModels = modelList.map((model) => ({
      displayName: model.display_name,
      id: model.id,
      owned_by: model.owned_by,
    }));

    return processMultiProviderModelList(formattedModels, 'bullmodel');
  },
  provider: ModelProvider.BullModel,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeBullModelAI = createOpenAICompatibleRuntime(params);
