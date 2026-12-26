import { ModelProvider } from 'model-bank';
import neuroroutersModels from 'model-bank/neurorouters';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface NeuroRoutersModelCard {
  id: string;
  object?: string;
  owned_by?: string;
}

const NEUROROUTERS_MODEL_MAP = new Map(neuroroutersModels.map((model) => [model.id, model]));

export const params = {
  baseURL: 'https://neurorouters.com/api/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_NEUROROUTERS_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: NeuroRoutersModelCard[] | null };
    const rawList: NeuroRoutersModelCard[] = modelsPage.data || [];

    const modelList = rawList
      .filter((model) => Boolean(model?.id))
      .map(({ id }) => {
        const card = NEUROROUTERS_MODEL_MAP.get(id);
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

    return await processMultiProviderModelList(modelList, 'neurorouters');
  },
  provider: ModelProvider.NeuroRouters,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeNeuroRoutersAI = createOpenAICompatibleRuntime(params);
