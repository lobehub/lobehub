import type { ModelProviderCard } from '../types';

// ref: https://nodehelix.io/models
const NodeHelix: ModelProviderCard = {
  apiKeyUrl: 'https://nodehelix.io/dashboard/ai',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash',
  description:
    'NodeHelix is an AI inference gateway providing OpenAI-compatible and Anthropic Messages APIs for DeepSeek, GLM, and Seed models with prepaid IDR billing.',
  id: 'nodehelix',
  modelsUrl: 'https://nodehelix.io/models',
  name: 'NodeHelix',
  settings: {
    disableBrowserRequest: true, // API does not send Access-Control-Allow-Origin headers
    proxyUrl: {
      placeholder: 'https://nodehelix.io/api/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://nodehelix.io',
};

export default NodeHelix;
