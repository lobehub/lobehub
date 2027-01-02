import type { ModelProviderCard } from '../types';

const Protoface: ModelProviderCard = {
  chatModels: [],
  checkModel: 'deepseek/deepseek-v4.1-flash-1214',
  description: 'OpenAI-compatible text API for DeepSeek, Kimi and GLM models.',
  disableBrowserRequest: true,
  id: 'protoface',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://llm.protoface.com/v1/models',
  name: 'Protoface',
  settings: {
    disableBrowserRequest: true,
    proxyUrl: { placeholder: 'https://llm.protoface.com/v1' },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://protoface.com',
};

export default Protoface;
