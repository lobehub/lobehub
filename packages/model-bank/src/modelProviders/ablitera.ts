import { type ModelProviderCard } from '../types';

const Ablitera: ModelProviderCard = {
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash-abliterated-fast',
  description:
    'Ablitera is a Czech AI service offering chat and an OpenAI-compatible API for abliterated (uncensored) open-weight models, billed in CZK.',
  id: 'ablitera',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://ablitera.ai/en#models',
  name: 'Ablitera',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.ablitera.ai/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://ablitera.ai',
};

export default Ablitera;
