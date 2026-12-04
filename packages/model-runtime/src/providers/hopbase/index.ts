import { LOBE_DEFAULT_MODEL_LIST, ModelProvider } from 'model-bank';
import urlJoin from 'url-join';

import { createRouterRuntime } from '../../core/RouterRuntime';
import type { CreateRouterRuntimeOptions } from '../../core/RouterRuntime/createRuntime';
import { processMultiProviderModelList } from '../../utils/modelParse';
import { responsesAPIModels } from '../openai/modelId';
import { resolveProviderRouteModels } from '../utils/resolveProviderRouteModels';

export interface HopBaseModelCard {
  capabilities?: string[];
  context_window?: number;
  created?: number;
  display_name?: string;
  id: string;
  max_output_tokens?: number;
  name?: string;
  object?: string;
  owned_by?: string;
}

export interface HopBasePricingCatalogModel {
  cached_input?: number;
  capabilities?: string[];
  category?: 'audio' | 'chat' | 'image' | 'video' | string;
  context_window?: number;
  id: string;
  input?: number;
  name?: string;
  output?: number;
  price_unit?: 'character' | 'image' | 'second' | 'token' | string;
}

interface HopBasePricingCatalogPlatform {
  models?: HopBasePricingCatalogModel[];
  platform?: string;
}

interface HopBasePricingCatalogResponse {
  code?: number;
  data?: HopBasePricingCatalogPlatform[];
}

const DEFAULT_BASE_URL = 'https://api.hop-base.com';

const resolveBaseURL = (options: { baseURL?: string | null }) =>
  options.baseURL?.trim().replace(/\/v\d+[a-z]*\/?$/, '') || DEFAULT_BASE_URL;

const fetchCatalogMetadata = async (
  rootBaseURL: string,
): Promise<Map<string, HopBasePricingCatalogModel>> => {
  const catalog = new Map<string, HopBasePricingCatalogModel>();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch(urlJoin(rootBaseURL, '/api/v1/models/pricing'), {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return catalog;

    const json = (await res.json()) as HopBasePricingCatalogResponse;
    if (!Array.isArray(json?.data)) return catalog;

    for (const group of json.data) {
      if (!Array.isArray(group?.models)) continue;
      for (const item of group.models) {
        if (item?.id && !catalog.has(item.id)) {
          catalog.set(item.id, item);
        }
      }
    }
  } catch {
    // Public catalog enrichment is best-effort; key-scoped /v1/models remains authoritative.
  } finally {
    clearTimeout(timeoutId);
  }

  return catalog;
};

const mapModelType = (
  category?: string,
  capabilities?: Set<string>,
): 'chat' | 'image' | 'tts' | 'video' | undefined => {
  if (category === 'video' || (capabilities?.has('video_generation') && !capabilities.has('chat')))
    return 'video';
  if (category === 'image' || (capabilities?.has('image_generation') && !capabilities.has('chat')))
    return 'image';
  if (category === 'audio' || (capabilities?.has('tts') && !capabilities.has('chat'))) return 'tts';
  if (category === 'chat' || capabilities?.has('chat')) return 'chat';
  return undefined;
};

export const params: CreateRouterRuntimeOptions = {
  debug: {
    chatCompletion: () => process.env.DEBUG_HOPBASE_CHAT_COMPLETION === '1',
  },
  id: ModelProvider.HopBase,
  models: async ({ client }) => {
    const clientBaseURL = ((client as any).baseURL as string) || urlJoin(DEFAULT_BASE_URL, '/v1');
    const rootBaseURL = clientBaseURL.replace(/\/v\d+[a-z]*\/?$/, '') || DEFAULT_BASE_URL;

    const [modelsPage, catalogMap] = await Promise.all([
      client.models.list() as Promise<{ data?: HopBaseModelCard[] }>,
      fetchCatalogMetadata(rootBaseURL),
    ]);

    const rawList = Array.isArray(modelsPage?.data) ? modelsPage.data : [];

    const enrichedList = rawList
      .map((model) => {
        const meta = catalogMap.get(model.id);
        const capList = model.capabilities ?? meta?.capabilities;
        const capSet = Array.isArray(capList) ? new Set(capList) : undefined;
        const resolvedType = mapModelType(meta?.category, capSet);

        // Asynchronous video task endpoints (/v1/video/generate) are not chat models.
        if (resolvedType === 'video') return undefined;

        const displayName = model.display_name || model.name || meta?.name;
        const contextWindowTokens = model.context_window ?? meta?.context_window;

        const pricing =
          meta?.price_unit === 'token' &&
          (typeof meta.input === 'number' || typeof meta.output === 'number')
            ? {
                ...(typeof meta.input === 'number' && { input: meta.input }),
                ...(typeof meta.output === 'number' && { output: meta.output }),
                ...(typeof meta.cached_input === 'number' && { cachedInput: meta.cached_input }),
              }
            : undefined;

        return {
          ...model,
          ...(contextWindowTokens !== undefined && { contextWindowTokens }),
          ...(displayName && { displayName }),
          ...(model.max_output_tokens !== undefined && { maxOutput: model.max_output_tokens }),
          ...(pricing && { pricing }),
          ...(capSet?.has('reasoning') && { reasoning: true }),
          ...(resolvedType && { type: resolvedType }),
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== undefined);

    return processMultiProviderModelList(enrichedList, 'hopbase');
  },
  routers: (options, runtimeContext) => {
    const rootBaseURL = resolveBaseURL(options);

    return [
      {
        // HopBase serves Claude natively on the Anthropic Messages API at the root base URL (no /v1).
        apiType: 'anthropic',
        models: resolveProviderRouteModels(
          'anthropic',
          LOBE_DEFAULT_MODEL_LIST,
          runtimeContext?.model,
        ),
        options: {
          ...options,
          baseURL: rootBaseURL,
        },
      },
      {
        apiType: 'xai',
        models: resolveProviderRouteModels('xai', LOBE_DEFAULT_MODEL_LIST, runtimeContext?.model),
        options: {
          ...options,
          baseURL: urlJoin(rootBaseURL, '/v1'),
        },
      },
      {
        apiType: 'deepseek',
        models: resolveProviderRouteModels(
          'deepseek',
          LOBE_DEFAULT_MODEL_LIST,
          runtimeContext?.model,
        ),
        options: {
          ...options,
          baseURL: urlJoin(rootBaseURL, '/v1'),
        },
      },
      {
        // Covers OpenAI GPT/Codex, Gemini (all HopBase Gemini groups support Chat Completions),
        // Qwen, GLM, Kimi, Doubao Seed, Hunyuan, and other OpenAI-compatible models.
        apiType: 'openai',
        options: {
          ...options,
          baseURL: urlJoin(rootBaseURL, '/v1'),
          chatCompletion: {
            useResponseModels: [...Array.from(responsesAPIModels), /gpt-\d(?!\d)/, /^o\d/],
          },
        },
      },
    ];
  },
};

export const LobeHopBaseAI = createRouterRuntime(params);
