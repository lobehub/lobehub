import { ModelProvider, modelpop as modelpopModels } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import type { ChatCompletionErrorPayload } from '../../types';
import { AgentRuntimeErrorType } from '../../types/error';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface ModelPopModelCard {
  id: string;
}

const modelPopById = new Map(modelpopModels.map((card) => [card.id.toLowerCase(), card]));

export const params = {
  baseURL: 'https://modelpop.dev/v1',
  chatCompletion: {
    handleError: (error: any): Omit<ChatCompletionErrorPayload, 'provider'> | undefined => {
      let errorResponse: Response | undefined;
      if (error instanceof Response) {
        errorResponse = error;
      } else if (error && typeof error === 'object' && 'status' in error) {
        errorResponse = error as Response;
      }
      if (errorResponse && errorResponse.status === 401) {
        return {
          error: errorResponse.status,
          errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
        };
      }

      // Fall through to mapOpenAICompatibleError for all other HTTP statuses and OpenAI error codes.
      return undefined;
    },
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_MODELPOP_CHAT_COMPLETION === '1',
  },
  errorType: {
    bizError: AgentRuntimeErrorType.ProviderBizError,
    invalidAPIKey: AgentRuntimeErrorType.InvalidProviderAPIKey,
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: ModelPopModelCard[] = modelsPage?.data || [];

    // Prefer ModelPop's built-in card metadata (contextWindowTokens, maxOutput, pricing, abilities)
    // before falling back to upstream-provider heuristics inside processMultiProviderModelList.
    const enrichedModels = modelList.map((model) => {
      const localCard = modelPopById.get(model.id.toLowerCase());
      if (!localCard) return model;

      return {
        ...model,
        contextWindowTokens: localCard.contextWindowTokens,
        displayName: localCard.displayName,
        enabled: localCard.enabled,
        functionCall: localCard.abilities?.functionCall,
        maxOutput: localCard.maxOutput,
        pricing: localCard.pricing,
        reasoning: localCard.abilities?.reasoning,
        type: localCard.type,
        vision: localCard.abilities?.vision,
      };
    });

    return processMultiProviderModelList(enrichedModels, 'modelpop');
  },
  provider: ModelProvider.ModelPop,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeModelPopAI = createOpenAICompatibleRuntime(params);
