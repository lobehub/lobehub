import type { ModelProviderCard } from '../types';

// ref: https://api429.com/en/models
const Api429: ModelProviderCard = {
  apiKeyUrl: 'https://client.api429.com',
  chatModels: [],
  checkModel: 'gemini-3.8-flash',
  description:
    'API429 is a unified OpenAI-compatible AI API gateway offering access to Claude, GPT, Gemini, DeepSeek, Grok, and other models with transparent per-token pricing.',
  id: 'api429',
  modelsUrl: 'https://api429.com/en/models',
  name: 'API429',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://gateway.api429.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://api429.com',
};

export default Api429;
