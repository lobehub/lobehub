import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatibleFactory';

/**
 * Eden AI (https://www.edenai.co) is an OpenAI-compatible aggregator that
 * reaches models from many vendors behind a single API key. Model ids are the
 * `id` values returned by `GET /v3/models`, and a second base URL,
 * https://api.eu.edenai.run/v3, keeps inference inside the EU.
 */
export const LobeEdenAIAI = createOpenAICompatibleRuntime({
  baseURL: 'https://api.edenai.run/v3',
  debug: {
    chatCompletion: () => process.env.DEBUG_EDENAI_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.EdenAI,
});
