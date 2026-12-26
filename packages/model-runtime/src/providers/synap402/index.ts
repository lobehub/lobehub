import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export const LobeSynap402AI = createOpenAICompatibleRuntime({
  baseURL: 'https://synap402.com/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_SYNAP402_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.Synap402,
});
