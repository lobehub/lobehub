import type { ModelProviderCard } from '../types';

// Impact Relay serves GPT, Claude, Gemini and other vendors' models on one
// OpenAI-compatible endpoint with one API key. The catalog is fetched from
// https://api.impact-relay.com/v1/models; the flagship defaults live in
// `aiModels/impactrelay.ts`.
// ref: https://impact-relay.com/docs/quickstart
const ImpactRelay: ModelProviderCard = {
  chatModels: [],
  checkModel: 'gpt-6.2-sol',
  description:
    'Impact Relay serves GPT, Claude, Gemini and other models on one OpenAI-compatible API with one key and one pay-per-token balance.',
  id: 'impactrelay',
  modelsUrl: 'https://impact-relay.com/models',
  name: 'Impact Relay',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.impact-relay.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://impact-relay.com',
};

export default ImpactRelay;
