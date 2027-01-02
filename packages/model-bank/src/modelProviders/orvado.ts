import type { ModelProviderCard } from '../types';

// ref: https://orvado.dev/pricing (live catalog: https://orvado.dev/v1/pricing)
const Orvado: ModelProviderCard = {
  apiKeyUrl: 'https://orvado.dev/tokens',
  chatModels: [],
  checkModel: 'gpt-6.1-sol',
  description:
    'Orvado is a unified AI API gateway providing OpenAI-compatible access to frontier language models and image generation models from Anthropic, OpenAI, and Google through a single API key.',
  id: 'orvado',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://orvado.dev/pricing',
  name: 'Orvado',
  settings: {
    proxyUrl: {
      placeholder: 'https://orvado.dev/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://orvado.dev',
};

export default Orvado;
