import type { ModelProviderCard } from '../types';

const InferenceNet: ModelProviderCard = {
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash-1017',
  description:
    'Inference.net provides OpenAI-compatible serverless inference for frontier open-weight models with high throughput and low latency.',
  id: 'inferencenet',
  modelsUrl: 'https://inference.net/models',
  name: 'Inference.net',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.inference.net/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://inference.net',
};

export default InferenceNet;
