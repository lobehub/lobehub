import type { ModelProviderCard } from '../types';

// ref: https://neurorouters.com/models
const NeuroRouters: ModelProviderCard = {
  apiKeyUrl: 'https://neurorouters.com/billing?activeTab=api_keys',
  chatModels: [],
  checkModel: 'google/gemini-2.5-flash-lite',
  description:
    'NeuroRouters is a unified OpenAI-compatible LLM router offering access to models from OpenAI, Anthropic, Google, DeepSeek, Qwen, Muken, and more with transparent per-token pricing.',
  id: 'neurorouters',
  modelsUrl: 'https://neurorouters.com/models',
  name: 'NeuroRouters',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://neurorouters.com/api/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://neurorouters.com',
};

export default NeuroRouters;
