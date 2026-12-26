import OpenAI from 'openai';
import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export interface SebAIModelCard {
  id: string;
}

export const params = {
  baseURL: 'https://sebaioffical.lovable.app/api/sebaiapi',
  customClient: {
    // Seb AI authenticates with an `X-API-Key` header, not just the OpenAI SDK's default `Authorization: Bearer` — so the key is sent both ways.
    createClient: (options) =>
      new OpenAI({
        ...options,
        defaultHeaders: {
          ...options.defaultHeaders,
          ...(options.apiKey ? { 'X-API-Key': options.apiKey } : {}),
        },
      }),
  },
  debug: { chatCompletion: () => process.env.DEBUG_SEBAI_CHAT_COMPLETION === '1' },
  models: async ({ client }) => {
    const { LOBE_DEFAULT_MODEL_LIST } = await import('model-bank');
    const modelsPage = (await client.models.list()) as any;
    const modelList: SebAIModelCard[] = Array.isArray(modelsPage?.data) ? modelsPage.data : [];
    return modelList
      .map((model) => {
        const knownModel = LOBE_DEFAULT_MODEL_LIST.find((m) => m.id === model.id);
        return {
          description: knownModel?.description,
          displayName: knownModel?.displayName || model.id,
          enabled: knownModel?.enabled || false,
          id: model.id,
        };
      })
      .filter(Boolean);
  },
  provider: ModelProvider.SebAI,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeSebAIAI = createOpenAICompatibleRuntime(params);
