import { type ModelProviderCard } from '../types';

const SuperToken: ModelProviderCard = {
  chatModels: [],
  checkModel: 'supertoken/deepseek-v4.1-flash-1214',
  description:
    'SuperToken is a prepaid multi-model AI API marketplace offering OpenAI-compatible and Anthropic-compatible access to DeepSeek, Anthropic, OpenAI, Qwen, and GLM models with one API key.',
  id: 'supertoken',
  modelList: { showModelFetcher: true },
  modelsUrl: 'https://supertoken.id/models/',
  name: 'SuperToken',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.supertoken.id/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://supertoken.id',
};

export default SuperToken;
