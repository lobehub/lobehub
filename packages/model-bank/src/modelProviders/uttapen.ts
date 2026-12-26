import type { ModelProviderCard } from '../types';

// ref: https://uttapen.com/en/docs
const Uttapen: ModelProviderCard = {
  chatModels: [],
  checkModel: 'uttapen/piko',
  description:
    'Uttapen is an OpenAI-compatible gateway to 400+ models from OpenAI, Anthropic, Google, DeepSeek and more, with one API key and a prepaid wallet.',
  id: 'uttapen',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://uttapen.com/en/models',
  name: 'Uttapen',
  settings: {
    disableBrowserRequest: true, // CORS error
    proxyUrl: {
      placeholder: 'https://api.uttapen.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://uttapen.com/en',
};

export default Uttapen;
