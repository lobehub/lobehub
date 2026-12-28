import type { ModelProviderCard } from '../types';

const GreenPT: ModelProviderCard = {
  apiKeyUrl: 'https://account.greenpt.ai/api/keys',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash-1214',
  description:
    'GreenPT provides an OpenAI-compatible API for chat, embeddings and speech recognition with EU inference by default.',
  id: 'greenpt',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://docs.greenpt.ai/model-cards',
  name: 'GreenPT',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://api.greenpt.ai/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://greenpt.com/api',
};

export default GreenPT;
