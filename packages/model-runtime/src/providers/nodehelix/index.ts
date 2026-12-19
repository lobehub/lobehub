import { ModelProvider } from 'model-bank';
import nodehelixModels from 'model-bank/nodehelix';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface NodeHelixModelCard {
  id: string;
  object?: string;
  owned_by?: string;
}

const NON_CHAT_MODEL_ID_PATTERN = /^(?:seedance|seedream)-/i;

const NODEHELIX_MODEL_MAP = new Map(nodehelixModels.map((model) => [model.id, model]));

export const params = {
  baseURL: 'https://nodehelix.io/api/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_NODEHELIX_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: NodeHelixModelCard[] | null };
    const rawList: NodeHelixModelCard[] = modelsPage.data || [];

    const modelList = rawList
      .filter((model) => Boolean(model?.id) && !NON_CHAT_MODEL_ID_PATTERN.test(model.id))
      .map(({ id }) => {
        const card = NODEHELIX_MODEL_MAP.get(id);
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
          search: Boolean(card.abilities?.search),
          type: card.type,
          video: Boolean(card.abilities?.video),
          vision: Boolean(card.abilities?.vision),
        };
      });

    return await processMultiProviderModelList(modelList, 'nodehelix');
  },
  provider: ModelProvider.NodeHelix,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeNodeHelixAI = createOpenAICompatibleRuntime(params);
