import { ModelProvider } from 'model-bank';
import {
  type AiModelReasoningEffortSettings,
  createReasoningEffortSettings,
  REASONING_EFFORT_LEVELS,
  type ReasoningEffortLevel,
} from 'model-bank/aiModel';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export interface UncensoredLabsModelCard {
  capabilities?: string[];
  context_length?: number;
  description?: string;
  id: string;
  max_output_tokens?: number;
  name?: string;
  pricing?: {
    cached_nano_per_million?: string | number | null;
    input_nano_per_million?: string | number | null;
    output_nano_per_million?: string | number | null;
  };
  reasoning_efforts?: string[];
}

const VALID_REASONING_EFFORT_LEVELS = new Set<string>(REASONING_EFFORT_LEVELS);
const NON_REASONING_EFFORT_LEVELS = new Set<ReasoningEffortLevel>(['none', 'no_think']);

const nanoPerMillionToUsd = (value?: string | number | null): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1e9 : undefined;
};

const parseReasoningEffort = (efforts?: string[]): AiModelReasoningEffortSettings | undefined => {
  if (!Array.isArray(efforts)) return undefined;
  const levels = efforts.filter((level): level is ReasoningEffortLevel =>
    VALID_REASONING_EFFORT_LEVELS.has(level),
  );
  const hasActiveReasoning = levels.some((level) => !NON_REASONING_EFFORT_LEVELS.has(level));
  if (!hasActiveReasoning) return undefined;
  return createReasoningEffortSettings(levels);
};

export const params = {
  baseURL: 'https://uncensoredlabs.dev/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_UNCENSOREDLABS_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const rawList: UncensoredLabsModelCard[] = Array.isArray(modelsPage?.data)
      ? modelsPage.data
      : [];

    const normalizedList = rawList
      .filter((model): model is UncensoredLabsModelCard => Boolean(model?.id))
      .map((model) => {
        const input = nanoPerMillionToUsd(model.pricing?.input_nano_per_million);
        const output = nanoPerMillionToUsd(model.pricing?.output_nano_per_million);
        const cachedInput = nanoPerMillionToUsd(model.pricing?.cached_nano_per_million);
        const hasPricing = input !== undefined || output !== undefined || cachedInput !== undefined;
        const hasCapabilities = Array.isArray(model.capabilities);
        const hasReasoningEfforts = Array.isArray(model.reasoning_efforts);
        const reasoningEffort = parseReasoningEffort(model.reasoning_efforts);

        return {
          ...(model.context_length !== undefined && {
            contextWindowTokens: model.context_length,
          }),
          ...(model.description !== undefined && { description: model.description }),
          ...(model.name !== undefined && { displayName: model.name }),
          ...(hasCapabilities && {
            functionCall: model.capabilities!.includes('tools'),
            vision: model.capabilities!.includes('images'),
          }),
          id: model.id,
          ...(model.max_output_tokens !== undefined && {
            maxOutput: model.max_output_tokens,
          }),
          ...(hasPricing && {
            pricing: {
              ...(cachedInput !== undefined && { cachedInput }),
              ...(input !== undefined && { input }),
              ...(output !== undefined && { output }),
            },
          }),
          ...(hasReasoningEfforts && {
            reasoning: Boolean(reasoningEffort),
          }),
          ...(reasoningEffort && {
            settings: {
              reasoningEffort,
            },
          }),
        };
      });

    return await processMultiProviderModelList(normalizedList, 'uncensoredlabs');
  },
  provider: ModelProvider.UncensoredLabs,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeUncensoredLabsAI = createOpenAICompatibleRuntime(params);
