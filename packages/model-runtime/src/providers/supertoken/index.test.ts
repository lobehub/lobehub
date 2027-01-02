// @vitest-environment node
import { ModelProvider } from 'model-bank';

import { testProvider } from '../../providerTestUtils';
import { LobeSuperTokenAI } from './index';

const provider = ModelProvider.SuperToken;
const defaultBaseURL = 'https://api.supertoken.id/v1';

testProvider({
  Runtime: LobeSuperTokenAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_SUPERTOKEN_CHAT_COMPLETION',
  chatModel: 'supertoken/deepseek-v4.1-flash-1214',
  test: {
    skipAPICall: true,
  },
});
