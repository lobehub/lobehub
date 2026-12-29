import { ModelProvider } from 'model-bank';
import type OpenAI from 'openai';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import type { GenerateObjectOptions, GenerateObjectPayload } from '../../types';

export const params = {
  baseURL: 'https://maas-api.cn-huabei-1.xf-yun.com/v2',
  chatCompletion: {
    handlePayload: (payload) => {
      const {
        apiMode: _apiMode,
        enabledSearch: _enabledSearch,
        reasoning_effort: _reasoningEffort,
        thinking,
        top_k: _topK,
        ...rest
      } = payload as typeof payload & { top_k?: unknown };

      // This integration uses Chat Completions, including when a stored API mode
      // selects Responses. Chat reasoning uses thinking.type, not reasoning_effort.
      return {
        ...rest,
        stream: payload.stream ?? true,
        temperature: 1,
        ...(thinking?.type && { thinking: { type: thinking.type } }),
        top_p: 0.95,
      } as OpenAI.ChatCompletionCreateParamsStreaming;
    },
    noUserId: true,
  },
  generateObject: {
    handlePayload: (payload, requestPayload) => {
      const { reasoning_effort: _reasoningEffort, user: _user, ...rest } = requestPayload;
      return {
        ...rest,
        temperature: 1,
        ...(payload.thinking?.type && { thinking: { type: payload.thinking.type } }),
        top_p: 0.95,
      };
    },
    useToolsCalling: true,
  },
  provider: ModelProvider.SparkMaaS,
} satisfies OpenAICompatibleFactoryOptions;

const SparkMaaSRuntime = createOpenAICompatibleRuntime(params);

export class LobeSparkMaaSAI extends SparkMaaSRuntime {
  override async generateObject(payload: GenerateObjectPayload, options?: GenerateObjectOptions) {
    // Explicit tools generation also follows Chat Completions on this endpoint.
    return super.generateObject({ ...payload, responseApi: false }, options);
  }
}
