import type { ModelProviderCard } from '../types';

// ref: https://sinogate.ai/models
const SinoGate: ModelProviderCard = {
  apiKeyUrl: 'https://sinogate.ai/app/keys',
  chatModels: [],
  checkModel: 'deepseek-v4-1-flash-261017',
  description:
    'SinoGate is an OpenAI-compatible API gateway for Chinese foundation models. Access DeepSeek, Qwen, GLM, Kimi, MiniMax, and multimodal models with one API key and USD billing.',
  id: 'sinogate',
  modelsUrl: 'https://sinogate.ai/models',
  name: 'SinoGate',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.sinogate.ai/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://sinogate.ai',
};

export default SinoGate;
