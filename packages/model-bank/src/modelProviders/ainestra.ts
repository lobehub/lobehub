import type { ModelProviderCard } from '../types';

// ref: https://ainestracloud.com/pricing/ and https://docs.ainestracloud.com/
const Ainestra: ModelProviderCard = {
  apiKeyUrl: 'https://api.ainestracloud.com/keys',
  chatModels: [],
  checkModel: 'gpt-5.6-sol',
  description:
    'Ainestra Cloud is a unified multimodal AI API gateway supporting OpenAI, Anthropic, and Gemini models alongside async Video, Music, 3D, and 4K/8K Image generation.',
  id: 'ainestra',
  modelsUrl: 'https://ainestracloud.com/models/',
  name: 'Ainestra Cloud',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.ainestracloud.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://ainestracloud.com/?utm_source=lobehub',
};

export default Ainestra;
