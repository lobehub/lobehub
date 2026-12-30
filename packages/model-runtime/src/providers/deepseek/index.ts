import { ModelProvider } from 'model-bank';

import {
  createAnthropicCompatibleParams,
  createAnthropicCompatibleRuntime,
} from '../../core/anthropicCompatible';
import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import type { CreateRouterRuntimeOptions } from '../../core/RouterRuntime';
import { createRouterRuntime } from '../../core/RouterRuntime';
import { resolveToolResultAnchoring } from '../../core/toolResultAnchoring';
import { rewriteBaseURLPath, stripBaseURLPath } from '../../utils/baseURL';
import { buildDeepSeekAnthropicPayload, buildDeepSeekOpenAIPayload } from './chatPayload';
import {
  buildDeepSeekGenerateObjectPayload,
  createDeepSeekAnthropicGenerateObject,
} from './generateObject';
import { fetchDeepSeekModels } from './modelFetch';
import { deepseekRuntimeModels } from './runtimeModels';

const DEFAULT_DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';
const DEFAULT_DEEPSEEK_ANTHROPIC_BASE_URL = 'https://api.deepseek.com/anthropic';
const DEEPSEEK_ANTHROPIC_BASE_URL_PATTERN = /\/anthropic\/?$/;
const DEEPSEEK_ANTHROPIC_MODEL_BASE_URL_PATTERN = /\/anthropic(?:\/v1\/messages)?\/?$/;
const DEEPSEEK_ANTHROPIC_MESSAGES_PATH_PATTERN = /\/v1\/messages\/?$/;

// The official endpoint anchors by default; DEEPSEEK_TOOL_ANCHORING decides for every relay at
// once. A router channel's own `toolResultAnchoring` is applied before this gate is consulted.
const anchorDeepSeekToolsInToolResults = ({ baseURL }: { baseURL?: string }) =>
  resolveToolResultAnchoring({
    baseURL,
    officialHosts: ['api.deepseek.com'],
    override: process.env.DEEPSEEK_TOOL_ANCHORING,
  });

type DeepSeekSDKType = 'anthropic' | 'openai';

const normalizeDeepSeekAnthropicBaseURL = (baseURL?: string | null) =>
  baseURL ? stripBaseURLPath(baseURL, DEEPSEEK_ANTHROPIC_MESSAGES_PATH_PATTERN) : undefined;

const normalizeDeepSeekOpenAIModelBaseURL = (baseURL?: string | null) => {
  if (!baseURL) return DEFAULT_DEEPSEEK_BASE_URL;

  return rewriteBaseURLPath(baseURL, (path) =>
    path
      .replace(DEEPSEEK_ANTHROPIC_MODEL_BASE_URL_PATTERN, '/v1')
      .replace(DEEPSEEK_ANTHROPIC_MESSAGES_PATH_PATTERN, '/v1'),
  );
};

/**
 * `sdkType` explicitly selects the DeepSeek SDK wrapper for router-runtime channels.
 * Legacy baseURL suffix matching is only kept for existing configs that have not set it.
 */
const resolveDeepSeekSDKType = (sdkType: unknown): DeepSeekSDKType | undefined => {
  if (sdkType === undefined || sdkType === null || sdkType === '') return undefined;
  if (sdkType === 'anthropic' || sdkType === 'openai') return sdkType;

  throw new Error(`Unsupported DeepSeek sdkType: ${String(sdkType)}`);
};

export const anthropicParams = createAnthropicCompatibleParams({
  baseURL: DEFAULT_DEEPSEEK_ANTHROPIC_BASE_URL,
  chatCompletion: {
    anchorToolsInToolResults: anchorDeepSeekToolsInToolResults,
    handlePayload: buildDeepSeekAnthropicPayload,
  },
  customClient: {},
  debug: {
    chatCompletion: () => process.env.DEBUG_DEEPSEEK_CHAT_COMPLETION === '1',
  },
  generateObject: createDeepSeekAnthropicGenerateObject,
  provider: ModelProvider.DeepSeek,
});

export const LobeDeepSeekAnthropicAI = createAnthropicCompatibleRuntime(anthropicParams);

export const openAIParams = {
  baseURL: DEFAULT_DEEPSEEK_BASE_URL,
  chatCompletion: {
    anchorToolsInToolResults: anchorDeepSeekToolsInToolResults,
    // DeepSeek upstream rejects requests where input alone exceeds the
    // model context window with a 400 carrying `max_completion=0` in the
    // message. Fail fast before round-tripping. See .
    contextPreFlight: { models: deepseekRuntimeModels },
    handlePayload: buildDeepSeekOpenAIPayload,
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_DEEPSEEK_CHAT_COMPLETION === '1',
  },
  // Deepseek don't support json format well
  // use Tools calling to simulate
  generateObject: {
    handlePayload: buildDeepSeekGenerateObjectPayload,
    useToolsCalling: true,
  },
  models: fetchDeepSeekModels,
  provider: ModelProvider.DeepSeek,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeDeepSeekOpenAI = createOpenAICompatibleRuntime(openAIParams);

type DeepSeekOpenAIRuntimeOptions = ConstructorParameters<typeof LobeDeepSeekOpenAI>[0];

const fetchDeepSeekModelsWithOpenAI = ({ options }: { options?: DeepSeekOpenAIRuntimeOptions }) => {
  const runtime = new LobeDeepSeekOpenAI({
    ...options,
    baseURL: normalizeDeepSeekOpenAIModelBaseURL(options?.baseURL),
  });

  return runtime.models();
};

const createOpenAIRouter = (baseURLPattern?: RegExp) => ({
  apiType: 'deepseek' as const,
  ...(baseURLPattern ? { baseURLPattern } : {}),
  id: 'openai-compatible',
  options: { remark: 'openai-compatible' },
  runtime: LobeDeepSeekOpenAI,
});

const createAnthropicRouter = ({
  baseURL,
  baseURLPattern,
}: {
  baseURL?: string;
  baseURLPattern?: RegExp;
} = {}) => ({
  apiType: 'deepseek' as const,
  ...(baseURLPattern ? { baseURLPattern } : {}),
  id: 'anthropic-compatible',
  options: {
    ...(baseURL ? { baseURL } : {}),
    remark: 'anthropic-compatible',
  },
  runtime: LobeDeepSeekAnthropicAI,
});

export const params: CreateRouterRuntimeOptions = {
  id: ModelProvider.DeepSeek,
  models: fetchDeepSeekModelsWithOpenAI,
  routers: (options) => {
    const sdkType = resolveDeepSeekSDKType(options.sdkType);

    if (sdkType === 'anthropic') {
      return [
        createAnthropicRouter({
          baseURL: normalizeDeepSeekAnthropicBaseURL(options.baseURL),
        }),
      ];
    }

    if (sdkType === 'openai') {
      return [createOpenAIRouter()];
    }

    return [
      createOpenAIRouter(/^(?!.*\/anthropic\/?$).+$/),
      createAnthropicRouter({ baseURLPattern: DEEPSEEK_ANTHROPIC_BASE_URL_PATTERN }),
    ];
  },
};

export const LobeDeepSeekAI = createRouterRuntime(params);
