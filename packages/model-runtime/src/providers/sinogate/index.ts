import { ModelProvider } from 'model-bank';

import {
  createOpenAICompatibleRuntime,
  type OpenAICompatibleFactoryOptions,
} from '../../core/openaiCompatibleFactory';

export const params = {
  baseURL: 'https://api.sinogate.ai/v1',
  debug: {
    chatCompletion: () => process.env.DEBUG_SINOGATE_CHAT_COMPLETION === '1',
  },
  provider: ModelProvider.SinoGate,
} satisfies OpenAICompatibleFactoryOptions;

export const LobeSinoGateAI = createOpenAICompatibleRuntime(params);
