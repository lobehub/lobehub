// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeAinestraAI, params } from './index';

testProvider({
  Runtime: LobeAinestraAI,
  chatDebugEnv: 'DEBUG_AINESTRA_CHAT_COMPLETION',
  chatModel: 'deepseek-v4-pro',
  defaultBaseURL: 'https://api.ainestracloud.com/v1',
  provider: ModelProvider.Ainestra,
});

describe('LobeAinestraAI', () => {
  it('fetches and normalizes models from /v1/models', async () => {
    const mockClient = {
      models: {
        list: vi.fn().mockResolvedValue({
          data: [
            { id: 'gpt-5.6-sol', object: 'model', owned_by: 'openai' },
            { id: 'claude-opus-4-8', object: 'model', owned_by: 'anthropic' },
            { id: 'deepseek-v4-pro', object: 'model', owned_by: 'deepseek' },
          ],
        }),
      },
    };
    const models = await params.models({ client: mockClient as any });
    expect(mockClient.models.list).toHaveBeenCalledTimes(1);
    expect(models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['gpt-5.6-sol', 'claude-opus-4-8', 'deepseek-v4-pro']),
    );
  });
});
