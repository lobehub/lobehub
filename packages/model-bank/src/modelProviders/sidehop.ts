import type { ModelProviderCard } from '../types';

// ref: https://sidehop.com/docs/
const Sidehop: ModelProviderCard = {
  apiKeyUrl: 'https://sidehop.com/dashboard/keys/',
  chatModels: [],
  checkModel: 'gpt-oss-20b',
  description:
    'Sidehop is an AI inference cloud with an OpenAI-compatible API for DeepSeek, Kimi, GLM, Qwen, MiniMax, Gemma and gpt-oss models, including uncensored models, billed per token.',
  id: 'sidehop',
  modelsUrl: 'https://sidehop.com/models/',
  name: 'Sidehop',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.sidehop.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://sidehop.com',
};

export default Sidehop;
