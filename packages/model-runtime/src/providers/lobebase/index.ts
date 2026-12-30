import { ModelProvider } from 'model-bank';
import lobebaseModels from 'model-bank/lobebase';

import { createRouterRuntime } from '../../core/RouterRuntime';
import type { ApiType } from '../../core/RouterRuntime/apiTypes';
import type { CreateRouterRuntimeOptions } from '../../core/RouterRuntime/createRuntime';
import { joinBaseURL, rewriteBaseURLPath } from '../../utils/baseURL';
import { processMultiProviderModelList } from '../../utils/modelParse';
import { responsesAPIModels } from '../openai/modelId';
import { resolveProviderRouteModels } from '../utils/resolveProviderRouteModels';

export const LOBEBASE_BASE_URL = 'https://api.lobebase.com';

/**
 * The gateway root for a request: the configured endpoint, else LobeBase's own,
 * without a trailing version (`/v1`) so the per-route suffixes are not doubled.
 */
const resolveBaseURL = (options: { baseURL?: string | null }) =>
  rewriteBaseURLPath(options.baseURL?.trim() ?? '', (path) =>
    path.replace(/\/+$/, '').replace(/\/v\d+[a-z]*$/, ''),
  ) || LOBEBASE_BASE_URL;

/**
 * Vendors whose models go through the vendor's own runtime. LobeBase serves
 * Anthropic Messages (`/v1/messages`) and Gemini (`/v1beta/models/...`) natively
 * and passes OpenAI-compatible vendor bodies through, so routing each model to
 * its vendor's runtime keeps the vendor's thinking, caching, search and
 * reasoning params, which the bundled cards (copied from the vendors) describe.
 * Everything else, GPT included, falls through to the OpenAI route.
 */
const VENDOR_ROUTES: { apiType: ApiType; path: string }[] = [
  // The Anthropic SDK appends `/v1/messages` itself.
  { apiType: 'anthropic', path: '' },
  // `@google/genai` appends `/v1beta/models/<model>:<method>` itself.
  { apiType: 'google', path: '' },
  { apiType: 'deepseek', path: '/v1' },
  { apiType: 'xai', path: '/v1' },
  { apiType: 'zhipu', path: '/v1' },
  { apiType: 'moonshot', path: '/v1' },
  { apiType: 'qwen', path: '/v1' },
  { apiType: 'xiaomimimo', path: '/v1' },
  { apiType: 'minimax', path: '/v1' },
];

export const params: CreateRouterRuntimeOptions = {
  debug: {
    chatCompletion: () => process.env.DEBUG_LOBEBASE_CHAT_COMPLETION === '1',
  },
  id: ModelProvider.LobeBase,
  models: async ({ client }) => {
    const modelsPage = (await (client as any).models.list()) as { data?: { id: string }[] };
    const modelList = (modelsPage.data ?? []).map((model) => ({ id: model.id }));

    return processMultiProviderModelList(modelList, 'lobebase');
  },
  routers: (options, runtimeContext) => {
    const baseURL = resolveBaseURL(options);

    return [
      ...VENDOR_ROUTES.map(({ apiType, path }) => ({
        apiType,
        models: resolveProviderRouteModels(
          apiType as Parameters<typeof resolveProviderRouteModels>[0],
          lobebaseModels,
          runtimeContext?.model,
        ),
        options: { baseURL: path ? joinBaseURL(baseURL, path) : baseURL },
      })),
      {
        apiType: 'openai',
        options: {
          baseURL: joinBaseURL(baseURL, '/v1'),
          chatCompletion: {
            useResponseModels: [...Array.from(responsesAPIModels), /gpt-\d(?!\d)/, /^o\d/],
          },
        },
      },
    ];
  },
};

export const LobeLobeBaseAI = createRouterRuntime(params);
