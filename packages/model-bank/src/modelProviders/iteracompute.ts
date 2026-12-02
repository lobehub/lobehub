import type { ModelProviderCard } from '../types';

// ref: https://iteracompute.com/pricing/
const IteraCompute: ModelProviderCard = {
  chatModels: [],
  checkModel: 'Auto',
  description:
    'IteraCompute is a unified OpenAI-compatible AI model gateway offering pay-as-you-go access to Claude, GPT, Gemini, DeepSeek, Qwen, Kimi, MiniMax, and GLM models with one API key.',
  id: 'iteracompute',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://iteracompute.com/models/',
  name: 'IteraCompute',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.iteracompute.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://iteracompute.com',
};

export default IteraCompute;
