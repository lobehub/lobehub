import { ModelProvider } from 'model-bank';
import type OpenAI from 'openai';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatibleFactory';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatibleFactory';
import type { ASROptions, ASRPayload, ASRResponse, ChatStreamPayload } from '../../types';
import { processModelList } from '../../utils/modelParse';

interface GreenPTTranscriptionResponse {
  results?: {
    channels?: Array<{
      alternatives?: Array<{ transcript?: string }>;
    }>;
  };
}

// The catalog also returns non-chat endpoints and aliases retiring on 4 January 2027.
// https://docs.greenpt.ai/support/changelog
const excludedModelIds = new Set([
  'green-rerank',
  'metis',
  'deepseek-v4-flash-0731',
  'deepseek-v4.1-flash',
  'glm-5.2',
  'kimi-k2.6',
  'kimi-k2.7-code',
  'kimi-k3',
]);

// GreenPT uses reasoning_effort rather than the native DeepSeek thinking field.
const disableDeepSeekReasoning = ({
  model,
  thinking,
}: Pick<ChatStreamPayload, 'model' | 'thinking'>) =>
  model.startsWith('deepseek-') && thinking?.type === 'disabled';

export const params = {
  baseURL: 'https://api.greenpt.ai/v1',
  chatCompletion: {
    handlePayload: (payload) => {
      const { presence_penalty: _, thinking: _thinking, ...rest } = payload;
      if (rest.model === 'deepseek-v4.1-flash-1214' || rest.model === 'glm-5.4') delete rest.n;
      if (disableDeepSeekReasoning(payload)) rest.reasoning_effort = 'none';

      return { ...rest, stream: rest.stream ?? true } as OpenAI.ChatCompletionCreateParamsStreaming;
    },
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_GREENPT_CHAT_COMPLETION === '1',
  },
  generateObject: {
    handlePayload: (payload, request) =>
      disableDeepSeekReasoning(payload) ? { ...request, reasoning_effort: 'none' } : request,
  },
  models: async ({ client }) => {
    const modelsPage = await client.models.list();
    const modelList = (Array.isArray(modelsPage?.data) ? modelsPage.data : []).filter((model) => {
      const id = model?.id;
      return (
        typeof id === 'string' &&
        id.trim() &&
        !excludedModelIds.has(id) &&
        !id.startsWith('glm-5.2-')
      );
    });

    return processModelList(modelList, {}, ModelProvider.GreenPT);
  },
  provider: ModelProvider.GreenPT,
} satisfies OpenAICompatibleFactoryOptions;

const GreenPTOpenAICompatibleRuntime = createOpenAICompatibleRuntime(params);

export class LobeGreenPTAI extends GreenPTOpenAICompatibleRuntime {
  async transcribe(payload: ASRPayload, options?: ASROptions): Promise<ASRResponse> {
    const url = new URL(`${this.baseURL.replace(/\/+$/, '')}/listen`);
    url.searchParams.set('model', this.getMappedModelId(payload.model));
    if (payload.language) url.searchParams.set('language', payload.language);

    try {
      const response = await fetch(url, {
        body: payload.file,
        headers: {
          'Authorization': `Bearer ${this._options.apiKey}`,
          'Content-Type': payload.file.type || 'application/octet-stream',
          ...options?.headers,
        },
        method: 'POST',
        signal: options?.signal,
      });

      if (!response.ok) {
        const error = new Error(`GreenPT transcription request failed: ${response.status}`);
        Object.assign(error, { status: response.status });
        throw error;
      }

      const data = (await response.json()) as GreenPTTranscriptionResponse;
      const text =
        data.results?.channels
          ?.map((channel) => channel.alternatives?.[0]?.transcript?.trim())
          .filter(Boolean)
          .join('\n') ?? '';

      return { text };
    } catch (error) {
      throw this.handleError(error);
    }
  }
}
