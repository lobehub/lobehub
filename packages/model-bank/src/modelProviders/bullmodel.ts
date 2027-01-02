import type { ModelProviderCard } from '../types';

const BullModel: ModelProviderCard = {
  apiKeyUrl: 'https://www.bullmodel.com/console/sign-in',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash',
  description:
    'BullModel is a unified OpenAI-compatible AI gateway providing access to 220+ frontier and open-weight models through one API key.',
  id: 'bullmodel',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://www.bullmodel.com/models/directory/',
  name: 'BullModel',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.bullmodel.com/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://www.bullmodel.com',
};

export default BullModel;
