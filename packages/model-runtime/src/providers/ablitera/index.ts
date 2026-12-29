import { ModelProvider } from 'model-bank';

import { createOpenAICompatibleRuntime } from '../../core/openaiCompatible';

export const LobeAbliteraAI = createOpenAICompatibleRuntime({
  baseURL: 'https://api.ablitera.ai/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_ABLITERA_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.Ablitera,
});
