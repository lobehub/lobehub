// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeProtofaceAI } from './index';

testProvider({
  Runtime: LobeProtofaceAI,
  provider: ModelProvider.Protoface,
  defaultBaseURL: 'https://llm.protoface.com/v1',
  chatDebugEnv: 'DEBUG_PROTOFACE_CHAT_COMPLETION',
  chatModel: 'deepseek/deepseek-v4.1-flash-1214',
});

describe('Protoface model discovery', () => {
  it('preserves canonical IDs and provider-specific capabilities from the catalog', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          object: 'list',
          data: [
            {
              id: 'deepseek/deepseek-v4.1-flash-1214',
              object: 'model',
              created: 1797285594,
              owned_by: 'protoface',
            },
            { id: 'z-ai/glm-5.3', object: 'model', created: 1787928595, owned_by: 'protoface' },
          ],
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const runtime = new LobeProtofaceAI({ apiKey: 'protoface-test-key', fetch });
    const models = await runtime.models();

    expect(String(fetch.mock.calls[0][0])).toBe('https://llm.protoface.com/v1/models');
    expect(models).toHaveLength(2);
    expect(models[0]).toMatchObject({
      id: 'deepseek/deepseek-v4.1-flash-1214',
      contextWindowTokens: 1048576,
      functionCall: true,
      reasoning: true,
      vision: true,
    });
    expect(models[1]).toMatchObject({ id: 'z-ai/glm-5.3', vision: false, functionCall: true });
  });
});
