import { type AIChatModelCard, ModelProvider } from 'model-bank';
import bf16Models from 'model-bank/bf16';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';

export const BF16_BASE_URL = 'https://api.bf16.ai/v1';

export interface BF16ModelCard {
  architecture?: {
    input_modalities?: string[];
    modality?: string;
    output_modalities?: string[];
  };
  bf16?: {
    context_window?: number;
    description?: string;
    display_name?: string;
    max_output_tokens?: number;
    pricing_usd_per_1m?: {
      cached_input?: number | string;
      input?: number | string;
      output?: number | string;
    };
    supports_reasoning?: boolean;
    supports_tools?: boolean;
    supports_vision?: boolean;
  };
  context_length?: number;
  context_window?: number;
  created?: number | string;
  description?: string;
  id: string;
  input_modalities?: string[];
  max_output_tokens?: number;
  max_tokens?: number;
  modalities?: {
    input?: string[];
    output?: string[];
  };
  name?: string;
  output_modalities?: string[];
  pricing?: {
    completion?: number | string;
    input_cache_read?: number | string;
    prompt?: number | string;
  };
  supported_parameters?: string[];
  supports_reasoning?: boolean;
  supports_tools?: boolean;
  supports_vision?: boolean;
  top_provider?: {
    context_length?: number;
    max_completion_tokens?: number;
  };
}

const bf16LocalModelMap = new Map<string, AIChatModelCard>(
  bf16Models.map((model) => [model.id.toLowerCase(), model]),
);

const parseNonNegativeNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
};

const parsePerTokenUsdToPerMillion = (value: unknown): number | undefined => {
  const parsed = parseNonNegativeNumber(value);
  if (parsed === undefined) return undefined;
  return Number((parsed * 1_000_000).toPrecision(6));
};

const resolvePositiveNumber = (...values: unknown[]): number | undefined => {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      return value;
    }
  }
  return undefined;
};

const resolvePricing = (model: BF16ModelCard, localCard?: AIChatModelCard) => {
  const perMillion = model.bf16?.pricing_usd_per_1m;
  const perToken = model.pricing;

  const input =
    parseNonNegativeNumber(perMillion?.input) ?? parsePerTokenUsdToPerMillion(perToken?.prompt);
  const output =
    parseNonNegativeNumber(perMillion?.output) ??
    parsePerTokenUsdToPerMillion(perToken?.completion);
  const cachedInput =
    parseNonNegativeNumber(perMillion?.cached_input) ??
    parsePerTokenUsdToPerMillion(perToken?.input_cache_read);

  if (input !== undefined || output !== undefined || cachedInput !== undefined) {
    return {
      ...(cachedInput !== undefined && { cachedInput }),
      ...(input !== undefined && { input }),
      ...(output !== undefined && { output }),
    };
  }

  if (localCard?.pricing?.units) {
    return { units: localCard.pricing.units };
  }

  return undefined;
};

const resolveInputModalities = (model: BF16ModelCard): string[] | undefined => {
  if (Array.isArray(model.modalities?.input)) return model.modalities.input;
  if (Array.isArray(model.input_modalities)) return model.input_modalities;
  if (Array.isArray(model.architecture?.input_modalities)) {
    return model.architecture.input_modalities;
  }
  return undefined;
};

const resolveOutputModalities = (model: BF16ModelCard): string[] | undefined => {
  if (Array.isArray(model.modalities?.output)) return model.modalities.output;
  if (Array.isArray(model.output_modalities)) return model.output_modalities;
  if (Array.isArray(model.architecture?.output_modalities)) {
    return model.architecture.output_modalities;
  }
  return undefined;
};

const resolveModelType = (model: BF16ModelCard, localCard?: AIChatModelCard) => {
  const outputModalities = resolveOutputModalities(model)?.map((item) => item.toLowerCase());
  if (outputModalities) {
    if (outputModalities.includes('embedding')) return 'embedding';
    if (outputModalities.includes('image') && !outputModalities.includes('text')) return 'image';
    if (outputModalities.includes('text')) return 'chat';
  }

  const modality = model.architecture?.modality;
  if (typeof modality === 'string' && modality.includes('->')) {
    const right = modality.split('->')[1]?.trim().toLowerCase();
    if (right === 'image' || right === 'embedding') return right;
  }

  return localCard?.type;
};

const resolveVision = (model: BF16ModelCard, localCard?: AIChatModelCard): boolean | undefined => {
  if (typeof model.supports_vision === 'boolean') return model.supports_vision;
  if (typeof model.bf16?.supports_vision === 'boolean') return model.bf16.supports_vision;

  const inputModalities = resolveInputModalities(model);
  if (inputModalities) {
    return inputModalities.some((item) => item.toLowerCase() === 'image');
  }

  return localCard ? Boolean(localCard.abilities?.vision) : undefined;
};

const resolveAbility = (
  direct: unknown,
  nested: unknown,
  supportedParams: string[] | undefined,
  paramKey: string,
  localCard: AIChatModelCard | undefined,
  abilityKey: 'functionCall' | 'reasoning',
): boolean | undefined => {
  if (typeof direct === 'boolean') return direct;
  if (typeof nested === 'boolean') return nested;
  if (Array.isArray(supportedParams)) return supportedParams.includes(paramKey);
  return localCard ? Boolean(localCard.abilities?.[abilityKey]) : undefined;
};

export const params = {
  baseURL: BF16_BASE_URL,
  debug: {
    chatCompletion: () => process.env.DEBUG_BF16_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as { data?: BF16ModelCard[] };
    const rawList = Array.isArray(modelsPage?.data) ? modelsPage.data : [];

    const formattedModels = rawList
      .filter((model): model is BF16ModelCard => typeof model?.id === 'string' && !!model.id.trim())
      .map((model) => {
        // Prefer bf16.ai's remote metadata, then bf16.ai's bundled card, before falling back
        // to upstream-provider cards in processMultiProviderModelList.
        const localCard = bf16LocalModelMap.get(model.id.toLowerCase());
        const supportedParams = Array.isArray(model.supported_parameters)
          ? model.supported_parameters
          : undefined;
        const pricing = resolvePricing(model, localCard);

        return {
          contextWindowTokens: resolvePositiveNumber(
            model.context_length,
            model.context_window,
            model.bf16?.context_window,
            model.top_provider?.context_length,
            localCard?.contextWindowTokens,
          ),
          created: model.created,
          description: model.description ?? model.bf16?.description ?? localCard?.description,
          displayName: model.name || model.bf16?.display_name || localCard?.displayName,
          functionCall: resolveAbility(
            model.supports_tools,
            model.bf16?.supports_tools,
            supportedParams,
            'tools',
            localCard,
            'functionCall',
          ),
          id: model.id,
          maxOutput: resolvePositiveNumber(
            model.max_output_tokens,
            model.max_tokens,
            model.bf16?.max_output_tokens,
            model.top_provider?.max_completion_tokens,
            localCard?.maxOutput,
          ),
          ...(pricing && { pricing }),
          reasoning: resolveAbility(
            model.supports_reasoning,
            model.bf16?.supports_reasoning,
            supportedParams,
            'reasoning',
            localCard,
            'reasoning',
          ),
          releasedAt: localCard?.releasedAt,
          type: resolveModelType(model, localCard),
          vision: resolveVision(model, localCard),
        };
      });

    return processMultiProviderModelList(formattedModels, 'bf16');
  },
  provider: ModelProvider.BF16,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeBF16AI = createOpenAICompatibleRuntime(params);
