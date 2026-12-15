import type { ModelProviderCard } from '../types';

export const ModellixProviderCard: ModelProviderCard = {
  apiKeyUrl: 'https://www.modellix.ai/console/api-key',
  chatModels: [],
  description: 'Access language models through the Modellix API.',
  id: 'modellix',
  modelsUrl: 'https://www.modellix.ai/llm',
  name: 'Modellix',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: { placeholder: 'https://llm.modellix.ai/v1' },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://www.modellix.ai',
};
