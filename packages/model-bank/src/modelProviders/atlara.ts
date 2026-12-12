import type { ModelProviderCard } from '../types';

const Atlara: ModelProviderCard = {
  apiKeyUrl: 'https://cloud.atlara.ai',
  chatModels: [],
  checkModel: 'DeepSeek-V4.1-Flash',
  description:
    'Atlara serves open-weight models such as GLM, DeepSeek, Qwen, Nemotron, Gemma and Llama through one OpenAI-compatible API, with streaming and tool calling.',
  id: 'atlara',
  modelsUrl: 'https://api.atlara.ai/v1/model-catalogue',
  name: 'Atlara',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.atlara.ai/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://atlara.ai',
};

export default Atlara;
