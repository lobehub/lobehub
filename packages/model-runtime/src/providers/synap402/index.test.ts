// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import { LobeSynap402AI } from './index';

testProvider({
  Runtime: LobeSynap402AI,
  provider: ModelProvider.Synap402,
  defaultBaseURL: 'https://synap402.com/v1',
  chatDebugEnv: 'DEBUG_SYNAP402_CHAT_COMPLETION',
  chatModel: 'qwen3-coder-30b',
});

describe('LobeSynap402AI registration', () => {
  it('is the runtime registered for the synap402 provider id', () => {
    expect(providerRuntimeMap[ModelProvider.Synap402]).toBe(LobeSynap402AI);
  });

  it('uses a custom base URL when one is configured', () => {
    const instance = new LobeSynap402AI({ apiKey: 'test', baseURL: 'https://example.com/v1' });

    expect(instance.baseURL).toBe('https://example.com/v1');
  });
});
