import type { ModelProviderCard } from '../types';

/**
 * Teapot Router is a pay-as-you-go API relay for coding agents: one key serves
 * Claude and GPT models over OpenAI- and Anthropic-compatible endpoints.
 * ref: https://teapotrouter.com/pricing
 */
const TeapotRouter: ModelProviderCard = {
  apiKeyUrl: 'https://teapotrouter.com/en/dashboard/keys',
  chatModels: [],
  checkModel: 'claude-haiku-4-5',
  description:
    'Teapot Router is a pay-as-you-go API relay that serves Claude and GPT models to coding agents over OpenAI- and Anthropic-compatible endpoints; prepaid credit never expires.',
  enabled: true,
  id: 'teapotrouter',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://teapotrouter.com/pricing',
  name: 'Teapot Router',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.teapotrouter.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://teapotrouter.com',
};

export default TeapotRouter;
