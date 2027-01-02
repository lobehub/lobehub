import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export const LobeNexRouteAI = createOpenAICompatibleRuntime({
  baseURL: 'https://nexroute.run/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_NEXROUTE_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.NexRoute,
});
