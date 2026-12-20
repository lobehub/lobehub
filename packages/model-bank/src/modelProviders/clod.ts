import type { ModelProviderCard } from '../types';

// ref: https://clod.io/models
const CLoD: ModelProviderCard = {
  apiKeyUrl: 'https://app.clod.io',
  chatModels: [],
  checkModel: 'clod/qwen3p5-9b',
  description:
    'CLōD is a pay-as-you-go, OpenAI-compatible AI API from LōD Technologies that serves chat, embedding, image, and video models from many developers through one endpoint.',
  id: 'clod',
  modelsUrl: 'https://clod.io/models',
  name: 'CLōD',
  settings: {
    // The API answers CORS preflight without an Access-Control-Allow-Origin header.
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://api.clod.io/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://clod.io',
};

export default CLoD;
