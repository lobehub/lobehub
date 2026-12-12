import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export const LobeOpenRelayAI = createOpenAICompatibleRuntime({
  baseURL: 'https://inference.openrelay.inc/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_OPENRELAY_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.OpenRelay,
});
