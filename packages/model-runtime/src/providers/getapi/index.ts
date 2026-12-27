import { ModelProvider } from 'model-bank';
import getapiModels from 'model-bank/getapi';
import urlJoin from 'url-join';

import { createRouterRuntime } from '../../core/RouterRuntime';
import type { ApiType } from '../../core/RouterRuntime/apiTypes';
import type { CreateRouterRuntimeOptions } from '../../core/RouterRuntime/createRuntime';
import { processMultiProviderModelList } from '../../utils/modelParse';
import { responsesAPIModels } from '../openai/modelId';
import { resolveProviderRouteModels } from '../utils/resolveProviderRouteModels';

export const GETAPI_BASE_URL = 'https://api.getapi.pro';

/**
 * Strip trailing slashes and any version suffix (such as `/v1`) so per-route
 * SDK suffixes (`/v1/messages`, `/v1beta/models/...`, `/v1/responses`) are never doubled.
 */
const resolveBaseURL = (options: { baseURL?: string | null }) =>
  options.baseURL
    ?.trim()
    .replace(/\/+$/, '')
    .replace(/\/v\d+[a-z]*$/, '') || GETAPI_BASE_URL;

/**
 * GetAPI exposes native upstream protocols without wrapper translation:
 * - Anthropic Messages (`/v1/messages` with `x-api-key`)
 * - Google Gemini REST (`/v1beta/models/<model>:...` with `x-goog-api-key`)
 * - OpenAI Responses and Chat Completions (`/v1/*` with Bearer auth)
 * Routing each model to its native vendor runtime preserves prompt caching,
 * extended thinking, and reasoning parameters.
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
  { apiType: 'minimax', path: '/v1' },
];

export const params: CreateRouterRuntimeOptions = {
  debug: {
    chatCompletion: () => process.env.DEBUG_GETAPI_CHAT_COMPLETION === '1',
  },
  id: ModelProvider.GetAPI,
  models: async ({ client }) => {
    const modelsPage = (await (client as any).models.list()) as { data?: { id: string }[] };
    const modelList = (modelsPage.data ?? []).map((model) => ({ id: model.id }));

    return processMultiProviderModelList(modelList, 'getapi');
  },
  routers: (options, runtimeContext) => {
    const baseURL = resolveBaseURL(options);

    return [
      ...VENDOR_ROUTES.map(({ apiType, path }) => ({
        apiType,
        models: resolveProviderRouteModels(
          apiType as Parameters<typeof resolveProviderRouteModels>[0],
          getapiModels,
          runtimeContext?.model,
        ),
        options: { baseURL: path ? urlJoin(baseURL, path) : baseURL },
      })),
      {
        apiType: 'openai',
        options: {
          baseURL: urlJoin(baseURL, '/v1'),
          chatCompletion: {
            useResponseModels: [...Array.from(responsesAPIModels), /gpt-\d(?!\d)/, /(?:^|\/)o\d/],
          },
        },
      },
    ];
  },
};

export const LobeGetAPIAI = createRouterRuntime(params);
