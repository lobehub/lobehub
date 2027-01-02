import type { AiFullModelCard, ChatModelCard } from 'model-bank';
import { ModelProvider } from 'model-bank';
import orvadoModels from 'model-bank/orvado';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface OrvadoModelCard {
  id: string;
}

export const ORVADO_BASE_URL = 'https://orvado.dev/v1';

const orvadoLocalModelMap = new Map<string, AiFullModelCard>(
  orvadoModels.map((model) => [model.id.toLowerCase(), model]),
);

/**
 * Convert a bundled Orvado model-bank card into a fetched ChatModelCard while
 * preserving Orvado's local type (such as `'image'` for Gemini image IDs that
 * Google's native catalog classifies as `'chat'`), image parameters, pricing,
 * and metadata.
 */
const toOrvadoChatModelCard = (id: string, localModel: AiFullModelCard): ChatModelCard => {
  const { abilities, parameters } = localModel;

  return {
    ...(localModel.contextWindowTokens !== undefined && {
      contextWindowTokens: localModel.contextWindowTokens,
    }),
    description: localModel.description ?? '',
    displayName: localModel.displayName ?? id,
    enabled: localModel.enabled ?? false,
    ...(abilities?.files !== undefined && { files: abilities.files }),
    ...(abilities?.functionCall !== undefined && { functionCall: abilities.functionCall }),
    id,
    ...(abilities?.imageOutput !== undefined && { imageOutput: abilities.imageOutput }),
    ...(localModel.legacy !== undefined && { legacy: localModel.legacy }),
    ...(localModel.maxOutput !== undefined && { maxOutput: localModel.maxOutput }),
    ...(localModel.type === 'image' &&
      parameters && {
        parameters: parameters as ChatModelCard['parameters'],
      }),
    ...(localModel.pricing && { pricing: localModel.pricing }),
    ...(abilities?.reasoning !== undefined && { reasoning: abilities.reasoning }),
    ...(localModel.releasedAt !== undefined && { releasedAt: localModel.releasedAt }),
    ...(abilities?.search !== undefined && { search: abilities.search }),
    ...(localModel.settings && { settings: localModel.settings }),
    type: localModel.type,
    ...(abilities?.video !== undefined && { video: abilities.video }),
    ...(abilities?.vision !== undefined && { vision: abilities.vision }),
  };
};

export const params = {
  baseURL: ORVADO_BASE_URL,
  debug: {
    chatCompletion: () => process.env.DEBUG_ORVADO_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: OrvadoModelCard[] };
    const remoteModels = (modelsPage.data ?? []).filter((model) => !!model?.id);

    if (remoteModels.length === 0) return [];

    const unknownModels: Array<{ id: string }> = [];
    for (const model of remoteModels) {
      if (!orvadoLocalModelMap.has(model.id.toLowerCase())) {
        unknownModels.push({ id: model.id });
      }
    }

    const processedUnknownModels =
      unknownModels.length > 0 ? await processMultiProviderModelList(unknownModels, 'orvado') : [];
    const processedUnknownMap = new Map(
      processedUnknownModels.map((model) => [model.id.toLowerCase(), model]),
    );

    const result: ChatModelCard[] = [];
    for (const model of remoteModels) {
      const key = model.id.toLowerCase();
      const localModel = orvadoLocalModelMap.get(key);
      if (localModel) {
        result.push(toOrvadoChatModelCard(model.id, localModel));
        continue;
      }

      const processedModel = processedUnknownMap.get(key);
      if (processedModel) {
        result.push(processedModel);
      }
    }

    return result;
  },
  provider: ModelProvider.Orvado,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeOrvadoAI = createOpenAICompatibleRuntime(params);
