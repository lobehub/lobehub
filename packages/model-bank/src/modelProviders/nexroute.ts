import type { ModelProviderCard } from '../types';

const NexRoute: ModelProviderCard = {
  chatModels: [],
  checkModel: 'glm-4.7-flash',
  description:
    'NexRoute is a commercial OpenAI-compatible API gateway with its own billing and usage limits, offering chat, embeddings, image generation and speech models under one API key.',
  id: 'nexroute',
  modelsUrl: 'https://nexroute.run/docs',
  name: 'NexRoute',
  settings: {
    proxyUrl: {
      placeholder: 'https://nexroute.run/v1',
    },
    sdkType: 'openai',
    showModelFetcher: false,
  },
  url: 'https://nexroute.run',
};

export default NexRoute;
