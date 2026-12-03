import type { ModelProviderCard } from '../types';

const Brocoding: ModelProviderCard = {
  apiKeyUrl: 'https://brocod.ing/keys',
  chatModels: [],
  checkModel: 'gpt-6.2-sol',
  description:
    'Brocoding is an OpenAI-compatible gateway offering frontier models from Anthropic, OpenAI, Google, DeepSeek and more through a single API key.',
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
