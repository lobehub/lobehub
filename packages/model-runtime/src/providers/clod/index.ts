import type { ChatModelCard } from '@lobechat/types';
import { clod as clodModels, ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { MODEL_LIST_CONFIGS, processModelList } from '../../utils/modelParse';

/**
 * One row of CLōD's `GET /v1/models`. `modality` says what the model produces:
 * `chat`, `embedding`, `image`, `image_edit`, `video`, `video_edit`, `tts`, `stt` or `music`.
 */
export interface CLoDModelCard {
  context_length?: number | null;
  id: string;
  max_output_tokens?: number | null;
  modality?: string;
  object?: string;
  owned_by?: string;
  supports_reasoning?: boolean | null;
  supports_tools?: boolean | null;
  supports_vision?: boolean | null;
}

const CHAT_MODALITIES = new Set(['chat', 'embedding']);

const CLOD_MODEL_MAP = new Map(clodModels.map((model) => [model.id, model]));

export const params = {
  baseURL: 'https://api.clod.io/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_CLOD_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: CLoDModelCard[] | null };
    const rawList: CLoDModelCard[] = modelsPage.data || [];

    // LobeHub's chat provider surface covers chat and embeddings; image, video, speech
    // and music models use other CLōD endpoints and are left out of the list.
    const modelList = rawList
      .filter((model) => Boolean(model?.id))
      .filter((model) => !model.modality || CHAT_MODALITIES.has(model.modality))
      .map((model) => ({
        contextWindowTokens: model.context_length || undefined,
        id: model.id,
        maxOutput:
          typeof model.max_output_tokens === 'number' && model.max_output_tokens > 0
            ? model.max_output_tokens
            : undefined,
        pricing: CLOD_MODEL_MAP.get(model.id)?.pricing,
        type: model.modality === 'embedding' ? 'embedding' : undefined,
        ...(typeof model.supports_tools === 'boolean' && { functionCall: model.supports_tools }),
        ...(typeof model.supports_reasoning === 'boolean' && {
          reasoning: model.supports_reasoning,
        }),
        ...(typeof model.supports_vision === 'boolean' && { vision: model.supports_vision }),
      }));

    return (await processModelList(
      modelList,
      MODEL_LIST_CONFIGS.openai,
      'clod',
    )) as ChatModelCard[];
  },
  provider: ModelProvider.CLoD,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeCLoDAI = createOpenAICompatibleRuntime(params);
