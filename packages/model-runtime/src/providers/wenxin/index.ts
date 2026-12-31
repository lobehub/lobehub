import { ModelProvider } from 'model-bank';

import type { OpenAICompatibleFactoryOptions } from '../../core/openaiCompatible';
import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';
import { stripBaseURLPath } from '../../utils/baseURL';
import { processMultiProviderModelList } from '../../utils/modelParse';
import { createWenxinImage } from './createImage';
import { createWenxinVideo, WENXIN_VERSION_PATH } from './createVideo';

export interface WenxinModelCard {
  id: string;
}

export const params = {
  baseURL: 'https://qianfan.baidubce.com/v2',
  chatCompletion: {
    handlePayload: (payload) => {
      const { enabledSearch, thinking, ...rest } = payload;

      return {
        ...rest,
        stream: true,
        ...(enabledSearch && {
          web_search: {
            enable: true,
            enable_citation: true,
            enable_trace: true,
          },
        }),
        ...(thinking && {
          enable_thinking: thinking.type ? thinking.type !== 'disabled' : undefined,
          ...(thinking.budget_tokens !== undefined &&
            thinking.budget_tokens !== 0 && {
              thinking_budget: Math.min(Math.max(thinking.budget_tokens, 100), 16_384),
            }),
        }),
      } as any;
    },
  },
  createImage: createWenxinImage,
  createVideo: createWenxinVideo,
  handlePollVideoStatus: async (inferenceId, options) => {
    const { pollWenxinVideoStatus } = await import('./createVideo');
    return pollWenxinVideoStatus(inferenceId, {
      apiKey: options.apiKey,
      baseURL: stripBaseURLPath(options.baseURL || '', WENXIN_VERSION_PATH),
    });
  },
  debug: {
    chatCompletion: () => process.env.DEBUG_WENXIN_CHAT_COMPLETION === '1',
  },
  models: async ({ client }) => {
    const modelsPage = (await client.models.list()) as any;
    const modelList: WenxinModelCard[] = modelsPage.data;

    const standardModelList = modelList.map((model) => ({
      id: model.id,
    }));

    return processMultiProviderModelList(standardModelList, 'wenxin');
  },
  provider: ModelProvider.Wenxin,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeWenxinAI = createOpenAICompatibleRuntime(params);
