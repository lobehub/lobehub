import { ModelProvider } from 'model-bank';
import api429Models from 'model-bank/api429';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface Api429ModelCard {
  id: string;
  object?: string;
  owned_by?: string;
}

const API429_MODEL_MAP = new Map(api429Models.map((model) => [model.id, model]));

export const params = {
  baseURL: 'https://gateway.api429.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_API429_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: Api429ModelCard[] | null };
    const rawList: Api429ModelCard[] = modelsPage.data || [];

    const modelList = rawList
      .filter((model) => Boolean(model?.id))
      .map(({ id }) => {
        const card = API429_MODEL_MAP.get(id);
        if (!card) return { id };

        return {
          contextWindowTokens: card.contextWindowTokens,
          description: card.description,
          displayName: card.displayName,
          enabled: card.enabled,
          functionCall: Boolean(card.abilities?.functionCall),
          id,
          imageOutput: Boolean(card.abilities?.imageOutput),
          maxOutput: card.maxOutput,
          pricing: card.pricing,
          reasoning: Boolean(card.abilities?.reasoning),
          releasedAt: card.releasedAt,
          search: Boolean(card.abilities?.search),
          type: card.type,
          video: Boolean(card.abilities?.video),
          vision: Boolean(card.abilities?.vision),
        };
      });

    return await processMultiProviderModelList(modelList, 'api429');
  },
  provider: ModelProvider.Api429,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeApi429AI = createOpenAICompatibleRuntime(params);
