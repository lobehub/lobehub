import type { ModelProviderCard } from '../types';

// ref: https://bf16.ai/models
const BF16: ModelProviderCard = {
  apiKeyUrl: 'https://bf16.ai/dashboard/keys',
  chatModels: [],
  checkModel: 'qwen/qwen4-35b-a3b-uncensored',
  description:
    'bf16.ai provides unified OpenAI-compatible API access to uncensored open-weight language and multimodal models with smart routing, reasoning, vision, and tool calling.',
  id: 'bf16',
  modelsUrl: 'https://bf16.ai/models',
  name: 'bf16.ai',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.bf16.ai/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://bf16.ai',
};

export default BF16;
