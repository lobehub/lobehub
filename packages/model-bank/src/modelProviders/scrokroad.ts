import type { ModelProviderCard } from '../types';

// Scrokroad serves open-weight models through one OpenAI-compatible endpoint. The catalog
// changes with what is callable, so nothing is predefined here: `chatModels` stays empty and
// the list (with context window, max output, tool and reasoning support and prices) comes
// from the API's own /v1/models. See https://scrokroad.com/docs/integrations
const Scrokroad: ModelProviderCard = {
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash',
  description:
    'Scrokroad is an OpenAI-compatible API for open-weight models, including uncensored variants, on prepaid USD credits.',
  id: 'scrokroad',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://scrokroad.com/models',
  name: 'Scrokroad',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.scrokroad.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://scrokroad.com',
};

export default Scrokroad;
