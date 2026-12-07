import type { ModelProviderCard } from '@/types/llm';

// ref: https://www.edenai.co/docs/v3
const EdenAI: ModelProviderCard = {
  chatModels: [],
  checkModel: 'mistral-small-latest',
  description:
    'Eden AI provides unified, OpenAI-compatible access to models from many vendors (OpenAI, Anthropic, Google, Mistral, DeepSeek, and more) behind a single API key. A second endpoint keeps inference inside the EU.',
  id: 'edenai',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://www.edenai.co/models',
  name: 'Eden AI',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.edenai.run/v3',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://www.edenai.co',
};

export default EdenAI;
