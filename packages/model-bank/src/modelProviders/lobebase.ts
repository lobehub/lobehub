import type { ModelProviderCard } from '../types';

/**
 * LobeBase, the LLM API gateway from the LobeHub team. One key reaches
 * Anthropic, OpenAI, Google and other vendors' models through each vendor's
 * own API shape, billed at the vendors' list prices.
 * ref: https://lobebase.com/prices
 */
const LobeBase: ModelProviderCard = {
  apiKeyUrl: 'https://lobebase.com/api-keys?utm_source=lobehub&utm_medium=provider',
  chatModels: [],
  checkModel: 'gpt-6-luna',
  description:
    'LobeBase is an LLM API gateway from the LobeHub team: one API key for Claude, GPT, Gemini, Grok, Qwen, GLM, Kimi, DeepSeek, MiniMax and MiMo models, each served through its official API format and billed at official prices.',
  enabled: true,
  id: 'lobebase',
  modelsUrl: 'https://lobebase.com/prices?utm_source=lobehub&utm_medium=provider',
  name: 'LobeBase',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.lobebase.com',
    },
    sdkType: 'router',
    showModelFetcher: true,
    supportImageUrl: true,
    supportResponsesApi: true,
  },
  url: 'https://lobebase.com/?utm_source=lobehub&utm_medium=provider',
};

export default LobeBase;
