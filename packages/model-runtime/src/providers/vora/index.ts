import type { ReasoningEffortLevel } from 'model-bank';
import { createReasoningEffortSettings, ModelProvider, REASONING_EFFORT_LEVELS } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface VoraModelCard {
  capabilities?: string[];
  context_window?: number;
  created?: number;
  deployment?: string;
  description?: string;
  id: string;
  max_output_tokens?: number;
  modalities?: string[];
  name?: string;
  reasoning?: {
    default_effort?: string;
    supported?: boolean;
    supported_efforts?: string[];
  };
  type?: string;
}

const VALID_EFFORT_LEVELS = new Set<string>(REASONING_EFFORT_LEVELS);

const toReasoningEffortSettings = (reasoning?: VoraModelCard['reasoning']) => {
  if (!reasoning?.supported || !Array.isArray(reasoning.supported_efforts)) return undefined;

  const levels = reasoning.supported_efforts.filter((level): level is ReasoningEffortLevel =>
    VALID_EFFORT_LEVELS.has(level),
  );
  if (levels.length === 0) return undefined;

  const defaultLevel =
    reasoning.default_effort && levels.includes(reasoning.default_effort as ReasoningEffortLevel)
      ? (reasoning.default_effort as ReasoningEffortLevel)
      : undefined;

  return createReasoningEffortSettings(levels, { default: defaultLevel });
};

export const params = {
  baseURL: 'https://api.voracompute.com/v1',
  chatCompletion: {
    // Vora Compute vision accepts base64 JPEG, PNG, or WebP data URLs.
    forceImageBase64: true,
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_VORA_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: VoraModelCard[] = Array.isArray(modelsPage?.data) ? modelsPage.data : [];

    const liveChatModels = rawList.filter((m) => {
      if (!m?.id) return false;
      if (m.deployment && m.deployment !== 'live') return false;
      if (m.type && m.type !== 'chat') return false;
      return true;
    });

    const formattedModels = liveChatModels.map((m) => {
      const capabilities = Array.isArray(m.capabilities) ? m.capabilities : [];
      const modalities = Array.isArray(m.modalities) ? m.modalities : [];
      const reasoningEffort = toReasoningEffortSettings(m.reasoning);

      return {
        contextWindowTokens:
          typeof m.context_window === 'number' ? m.context_window : undefined,
        created: m.created,
        description: m.description ?? '',
        displayName: m.name ?? m.id,
        functionCall: capabilities.includes('tools'),
        id: m.id,
        maxOutput: typeof m.max_output_tokens === 'number' ? m.max_output_tokens : undefined,
        reasoning: m.reasoning?.supported === true || capabilities.includes('reasoning'),
        ...(reasoningEffort && {
          settings: {
            reasoningEffort,
          },
        }),
        structuredOutput: capabilities.includes('json'),
        type: 'chat' as const,
        vision: modalities.includes('image') || capabilities.includes('vision'),
      };
    });

    return await processMultiProviderModelList(formattedModels, 'vora');
  },
  provider: ModelProvider.Vora,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeVoraAI = createOpenAICompatibleRuntime(params);
