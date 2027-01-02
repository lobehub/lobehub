// @vitest-environment node
import { ModelProvider } from 'model-bank';

import { testProvider } from '../../providerTestUtils';
import { LobeAbliteraAI } from './index';

const provider = ModelProvider.Ablitera;
const defaultBaseURL = 'https://api.ablitera.ai/v1';

testProvider({
  Runtime: LobeAbliteraAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_ABLITERA_CHAT_COMPLETION',
  chatModel: 'deepseek-v4.1-flash-abliterated-fast',
  test: {
    skipAPICall: true,
  },
});
