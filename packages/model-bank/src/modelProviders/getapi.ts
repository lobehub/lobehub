import type { ModelProviderCard } from '../types';

/**
 * GetAPI, a unified USD AI API gateway operated by Kaelis Technologies, S.L.
 * Serves Anthropic Messages (/v1/messages), Google Gemini native REST
 * (/v1beta/models/...), OpenAI Responses/Chat (/v1/*), and OpenAI-compatible
 * vendor endpoints without wrapper translation.
 * ref: https://getapi.pro/pricing
 */
const GetAPI: ModelProviderCard = {
  apiKeyUrl: 'https://getapi.pro/keys',
  chatModels: [],
  checkModel: 'openai/gpt-6-luna',
  description:
    'GetAPI is a unified USD AI API gateway with a 0% platform top-up fee, native protocol pass-through (Anthropic Messages, OpenAI Responses/Chat, Gemini REST), prompt caching, per-call /v1/generation receipts, and zero prompt data retention.',
  id: 'getapi',
  modelsUrl: 'https://getapi.pro/models',
  name: 'GetAPI',
  settings: {
    proxyUrl: {
      placeholder: 'https://api.getapi.pro',
    },
    sdkType: 'router',
    showModelFetcher: true,
    supportResponsesApi: true,
  },
  url: 'https://getapi.pro',
};

export default GetAPI;
