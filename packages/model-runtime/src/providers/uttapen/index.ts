import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface UttapenModelCard {
  context_length?: number | null;
  created?: number;
  description?: string;
  id: string;
  input_modalities?: string[];
  kind?: string;
  name?: string;
  object: string;
  output_modalities?: string[];
  owned_by: string;
  supported_parameters?: string[];
  top_provider?: {
    max_completion_tokens?: number | null;
  } | null;
}

// Vendor prefix the gateway puts in front of display names, e.g. "OpenAI: GPT-5"
const stripVendorPrefix = (name: string) => {
  const colonIndex = name.indexOf(': ');
  return colonIndex === -1 ? name : name.slice(colonIndex + 2).trim();
};

export const params = {
  baseURL: 'https://api.uttapen.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_UTTAPEN_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: UttapenModelCard[] = modelsPage.data || [];

    // The gateway also lists image, video, speech and embedding models; only chat models with
    // text output belong in the chat model list
    const formattedModels = modelList
      .filter((model) => !model.kind || model.kind === 'text')
      .filter((model) => !model.output_modalities || model.output_modalities.includes('text'))
      .map((model) => {
        const { input_modalities, supported_parameters } = model;

        return {
          contextWindowTokens: model.context_length || undefined,
          description: model.description,
          displayName: model.name ? stripVendorPrefix(model.name) : model.id,
          functionCall: supported_parameters ? supported_parameters.includes('tools') : undefined,
          id: model.id,
          maxOutput: model.top_provider?.max_completion_tokens || undefined,
          reasoning: supported_parameters
            ? supported_parameters.includes('reasoning') ||
              supported_parameters.includes('reasoning_effort')
            : undefined,
          releasedAt: model.created
            ? new Date(model.created * 1000).toISOString().split('T')[0]
            : undefined,
          video: input_modalities ? input_modalities.includes('video') : undefined,
          vision: input_modalities ? input_modalities.includes('image') : undefined,
        };
      });

    return processMultiProviderModelList(formattedModels, 'uttapen');
  },
  provider: ModelProvider.Uttapen,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeUttapenAI = createOpenAICompatibleRuntime(params);
