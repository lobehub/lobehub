import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export const LobeSuperTokenAI = createOpenAICompatibleRuntime({
  baseURL: 'https://api.supertoken.id/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_SUPERTOKEN_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.SuperToken,
});
