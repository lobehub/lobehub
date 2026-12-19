import type { ModelProviderCard } from '../types';

// ref: https://synap402.com/models.html
const Synap402: ModelProviderCard = {
  apiKeyUrl: 'https://synap402.com/account.html#keys',
  chatModels: [],
  // the model the free tier serves (https://synap402.com/api/account/free-tier), so a new free key
  // passes the connection check instead of getting a 402 for a paid model
  checkModel: 'qwen3-coder-30b',
  description:
    'Synap402 is an OpenAI-compatible API for open-weight models, served on dedicated GPUs. It has per-token pricing and a free daily tier.',
  // the API's CORS policy only allows the Authorization and Content-Type request headers, so browser
  // requests from the OpenAI SDK (which adds x-stainless-* headers) fail the preflight
  disableBrowserRequest: true,
  id: 'synap402',
  modelsUrl: 'https://synap402.com/models.html',
  name: 'Synap402',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: {
      placeholder: 'https://synap402.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: false,
  },
  url: 'https://synap402.com',
};

export default Synap402;
