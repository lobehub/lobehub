// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeBrocodingAI, params } from './index';

testProvider({
  Runtime: LobeBrocodingAI,
  provider: ModelProvider.Brocoding,
  defaultBaseURL: 'https://brocod.ing/v1',
  chatDebugEnv: 'DEBUG_BROCODING_CHAT_COMPLETION',
  // A non-GPT model keeps the shared suite on the Chat Completions path
  // (`gpt-*` model ids are auto-routed to the Responses API).
  chatModel: 'claude-opus-5.5',
  invalidErrorType: 'InvalidProviderAPIKey',
  bizErrorType: 'ProviderBizError',
  test: {
    skipAPICall: true,
    skipErrorHandle: true,
  },
});

describe('LobeBrocodingAI - params', () => {
  it('should have correct baseURL and provider', () => {
    expect(params.baseURL).toBe('https://brocod.ing/v1');
    expect(params.provider).toBe(ModelProvider.Brocoding);
  });
});
