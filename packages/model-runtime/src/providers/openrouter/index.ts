import { ModelProvider } from 'model-bank';
import {
  type AiModelReasoningEffortSettings,
  createReasoningEffortSettings,
} from 'model-bank/aiModel';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { processMultiProviderModelList } from '../../utils/modelParse';
import { stripUnsupportedClaudeAssistantPrefill } from '../anthropic/claudePrefill';
import type { OpenRouterModelCard, OpenRouterReasoning } from './type';

const formatPrice = (price?: string) => {
  if (price === undefined || price === '-1') return undefined;
  return Number((Number(price) * 1e6).toPrecision(5));
};

const fetchOpenRouterModels = async (outputModality?: string) => {
  const url = new URL('https://openrouter.ai/api/v1/models');
  if (outputModality) url.searchParams.set('output_modalities', outputModality);

  const response = await fetch(url.toString());
  if (!response.ok) {
    throw new Error(`OpenRouter models API request failed with status ${response.status}`);
  }

  const data = (await response.json()) as { data: OpenRouterModelCard[] };
  return data.data;
};

export const params = {
  baseURL: 'https://openrouter.ai/api/v1',
  chatCompletion: {
    handlePayload: (payload) => {
      const {
        reasoning_effort,
        thinking,
        reasoning: _reasoning,
        thinkingLevel,
        imageAspectRatio,
        imageResolution,
        model,
        ...rest
      } = payload;

      let reasoning: OpenRouterReasoning | undefined;

      if (
        thinking?.type ||
        thinking?.budget_tokens !== undefined ||
        reasoning_effort ||
        thinkingLevel
      ) {
        if (thinking?.type === 'disabled') {
          reasoning = { enabled: false };
        } else if (thinking?.budget_tokens !== undefined) {
          reasoning = {
            max_tokens: thinking?.budget_tokens,
          };
        } else if (reasoning_effort) {
          reasoning = { effort: reasoning_effort };
        } else if (thinkingLevel) {
          reasoning = { effort: thinkingLevel };
        }
      }

      // Add modalities and image_config for image generation models
      const isImageModel = model.includes('-image') || model.includes('flux');
      const modalities =
        (payload as any).modalities ?? (isImageModel ? ['image', 'text'] : undefined);

      // Map imageResolution to image_size: '512' → '0.5K', others pass through.
      // OpenRouter's image_size field expects '0.5K' for 512px output; the rest
      // ('1K'/'2K'/'4K') are passed through verbatim.
      const imageSizeValue = imageResolution
        ? imageResolution === '512'
          ? '0.5K'
          : imageResolution
        : undefined;

      // 'auto' means use model default — omit the parameter
      const aspectRatioValue =
        imageAspectRatio && imageAspectRatio !== 'auto' ? imageAspectRatio : undefined;

      const image_config =
        (payload as any).image_config ??
        (isImageModel && (aspectRatioValue || imageSizeValue)
          ? {
              ...(aspectRatioValue && { aspect_ratio: aspectRatioValue }),
              ...(imageSizeValue && { image_size: imageSizeValue }),
            }
          : undefined);

      const messages = Array.isArray(rest.messages)
        ? stripUnsupportedClaudeAssistantPrefill(model, rest.messages)
        : rest.messages;

      return {
        ...rest,
        messages,
        ...(image_config && { image_config }),
        ...(modalities && { modalities }),
        model: payload.enabledSearch ? `${payload.model}:online` : payload.model,
        ...(reasoning && { reasoning }),
        stream: payload.stream ?? true,
      } as any;
    },
  },
  constructorOptions: {
    // App attribution for OpenRouter rankings: https://openrouter.ai/docs/app-attribution
    // Categories accept at most 2 recognized values per request and cannot be removed once merged.
    defaultHeaders: {
      'HTTP-Referer': 'https://lobehub.com',
      'X-OpenRouter-Categories': 'personal-agent,general-chat',
      'X-OpenRouter-Title': 'LobeHub',
    },
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_OPENROUTER_CHAT_COMPLETION === '1',
  },
  decide: { path: '/systemone', protocol: 'systemone' },
  generateObject: {
    handlePayload: (_payload, requestPayload) => ({
      ...requestPayload,
      messages: stripUnsupportedClaudeAssistantPrefill(
        requestPayload.model,
        requestPayload.messages,
      ),
    }),
  },
  models: async () => {
    // The default listing omits decision models; they are only returned when filtering by
    // their output modality, so fetch both lists.
    const [modelList, decisionModelList] = await Promise.all([
      fetchOpenRouterModels(),
      fetchOpenRouterModels('decisions').catch((error) => {
        console.error('[OpenRouter] Failed to fetch decision models:', error);
        return [];
      }),
    ]);

    const decisionModels = decisionModelList.map((model) => ({
      contextWindowTokens: model.top_provider?.context_length || model.context_length,
      description: model.description,
      displayName: model.name,
      id: model.id,
      // Decision models bill input tokens only.
      pricing: { input: formatPrice(model.pricing.prompt) },
      releasedAt: new Date(model.created * 1000).toISOString().split('T')[0],
      type: 'decision' as const,
    }));

    // Process the model info fetched from the frontend and convert to standard format
    const formattedModels = modelList.map((model) => {
      const { top_provider, architecture, pricing, supported_parameters } = model;

      const inputModalities = architecture.input_modalities || [];

      // Process the name, by default strip the colon and everything before it
      let displayName = model.name;
      const colonIndex = displayName.indexOf(':');
      if (colonIndex !== -1) {
        const prefix = displayName.slice(0, Math.max(0, colonIndex)).trim();
        const suffix = displayName.slice(Math.max(0, colonIndex + 1)).trim();

        const isDeepSeekPrefix = prefix.toLowerCase() === 'deepseek';
        const suffixHasDeepSeek = suffix.toLowerCase().includes('deepseek');

        if (isDeepSeekPrefix && !suffixHasDeepSeek) {
          displayName = model.name;
        } else {
          displayName = suffix;
        }
      }

      const inputPrice = formatPrice(pricing.prompt);
      const outputPrice = formatPrice(pricing.completion);
      const cachedInputPrice = formatPrice(pricing.input_cache_read);
      const writeCacheInputPrice = formatPrice(pricing.input_cache_write);

      const isFree = inputPrice === 0 && outputPrice === 0 && !displayName.endsWith('(free)');
      if (isFree) {
        displayName += ' (free)';
      }

      const hasReasoning = supported_parameters.includes('reasoning');

      return {
        contextWindowTokens: top_provider.context_length || model.context_length,
        description: model.description,
        displayName,
        functionCall: supported_parameters.includes('tools'),
        id: model.id,
        maxOutput:
          typeof top_provider.max_completion_tokens === 'number'
            ? top_provider.max_completion_tokens
            : typeof model.context_length === 'number'
              ? model.context_length
              : undefined,
        pricing: {
          cachedInput: cachedInputPrice,
          input: inputPrice,
          output: outputPrice,
          writeCacheInput: writeCacheInputPrice,
        },
        reasoning: hasReasoning,
        releasedAt: new Date(model.created * 1000).toISOString().split('T')[0],
        vision: inputModalities.includes('image'),
        // Merge all applicable extendParams for settings
        ...(() => {
          const extendParams: string[] = [];
          let reasoningEffort: AiModelReasoningEffortSettings | undefined;
          if (model.description && model.description.includes('`reasoning` `enabled`')) {
            extendParams.push('enableReasoning');
          }
          if (
            hasReasoning &&
            (model.id.includes('gpt-5.2') ||
              model.id.includes('gpt-5.4') ||
              model.id.includes('gpt-5.5'))
          ) {
            reasoningEffort = createReasoningEffortSettings([
              'none',
              'low',
              'medium',
              'high',
              'xhigh',
            ]);
            extendParams.push('textVerbosity');
          } else if (hasReasoning && model.id.includes('gpt-5.1')) {
            reasoningEffort = createReasoningEffortSettings(['none', 'low', 'medium', 'high']);
            extendParams.push('textVerbosity');
          } else if (hasReasoning && model.id.includes('gpt-5')) {
            reasoningEffort = createReasoningEffortSettings(['minimal', 'low', 'medium', 'high']);
            extendParams.push('textVerbosity');
          } else if (hasReasoning && model.id.includes('openai')) {
            reasoningEffort = createReasoningEffortSettings(['low', 'medium', 'high']);
            extendParams.push('textVerbosity');
          }
          if (hasReasoning && model.id.includes('claude')) {
            extendParams.push('enableReasoning', 'reasoningBudgetToken');
          }
          if (model.id.includes('claude') && writeCacheInputPrice && writeCacheInputPrice !== 0) {
            extendParams.push('disableContextCaching');
          }
          if (hasReasoning && model.id.includes('gemini-2.5')) {
            extendParams.push('reasoningBudgetToken');
          }
          if (hasReasoning && model.id.includes('gemini-3-pro')) {
            reasoningEffort = createReasoningEffortSettings(['low', 'high']);
          }
          if (hasReasoning && model.id.includes('gemini-3-flash')) {
            // Keeps the `high` level these models ran at before the card declared it.
            reasoningEffort = createReasoningEffortSettings(['minimal', 'low', 'medium', 'high'], {
              default: 'high',
            });
          }
          if (extendParams.length === 0 && !reasoningEffort) return {};
          return {
            settings: {
              ...(extendParams.length > 0 && { extendParams }),
              ...(reasoningEffort && { reasoningEffort }),
            },
          };
        })(),
      };
    });

    return await processMultiProviderModelList(
      [...formattedModels, ...decisionModels],
      'openrouter',
    );
  },
  provider: ModelProvider.OpenRouter,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeOpenRouterAI = createOpenAICompatibleRuntime(params);
