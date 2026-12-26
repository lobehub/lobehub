import type { ModelProviderCard } from '../types';

const Brocoding: ModelProviderCard = {
  apiKeyUrl: 'https://brocod.ing/keys',
  chatModels: [],
  checkModel: 'gpt-6.2-sol',
  description:
    'OpenAI-compatible AI API gateway: Claude, GPT, Gemini, DeepSeek, Grok and image models with one key, pay per token.',
  enabled: true,
  id: 'brocoding',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://brocod.ing/models',
  name: 'Brocoding',
  settings: {
    proxyUrl: {
      placeholder: 'https://brocod.ing/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://brocod.ing',
};

export default Brocoding;
