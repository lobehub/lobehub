import type { ModelProviderCard } from '../types';

const AiHubMix: ModelProviderCard = {
  apiKeyUrl: 'https://lobe.li/9mZhb4T',
  chatModels: [],
  checkModel: 'gpt-6-luna',
  description: 'AIHubMix provides access to multiple AI models through a unified API.',
  id: 'aihubmix',
  modelsUrl: 'https://docs.aihubmix.com/cn/api/Model-List',
  name: 'AIHubMix',
  settings: {
    proxyUrl: {
      placeholder: 'https://aihubmix.com',
    },
    sdkType: 'router',
    showModelFetcher: true,
    supportImageUrl: true,
    supportResponsesApi: true,
  },
  url: 'https://aihubmix.com?utm_source=lobehub',
};

export default AiHubMix;
