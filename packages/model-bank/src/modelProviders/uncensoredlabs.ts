import type { ModelProviderCard } from '../types';

const UncensoredLabs: ModelProviderCard = {
  apiKeyUrl: 'https://uncensoredlabs.dev/dashboard/keys',
  chatModels: [],
  checkModel: 'deepseek-v4.1-flash-1214',
  description:
    'Privacy-first OpenAI- and Anthropic-compatible API gateway serving abliterated and standard DeepSeek, GLM, Kimi, MiniMax, Mistral, and Qwen models with zero prompt retention.',
  id: 'uncensoredlabs',
  modelsUrl: 'https://uncensoredlabs.dev/models',
  name: 'UncensoredLabs',
  settings: {
    proxyUrl: {
      placeholder: 'https://uncensoredlabs.dev/v1',
    },
    sdkType: 'openai',
    showModelFetcher: true,
  },
  url: 'https://uncensoredlabs.dev',
};

export default UncensoredLabs;
