import type { ModelProviderCard } from '../types';

const HopBase: ModelProviderCard = {
  apiKeyUrl: 'https://api.hop-base.com/login',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash-1017',
  description:
    'HopBase is an enterprise AI gateway unifying chat, coding, image, video, and speech models across Claude, OpenAI, Gemini, DeepSeek, Qwen, GLM, Kimi, Grok, Kling, and Seedance with automatic failover and key-scoped quotas.',
  id: 'hopbase',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://hop-base.com/models',
  name: 'HopBase',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.hop-base.com',
    },
    sdkType: 'router',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://hop-base.com',
};

export default HopBase;
