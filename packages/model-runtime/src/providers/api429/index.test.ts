// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import { LobeApi429AI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

vi.mock('../lobehub', () => ({
  LobeHubAI: class LobeHubAI {},
}));

testProvider({
  Runtime: LobeApi429AI,
  chatDebugEnv: 'DEBUG_API429_CHAT_COMPLETION',
  chatModel: 'gemini-3.8-flash',
  defaultBaseURL: 'https://gateway.api429.com/v1',
  provider: ModelProvider.Api429,
});

describe('LobeApi429AI custom features', () => {
  let instance: InstanceType<typeof LobeApi429AI>;

  beforeEach(() => {
    instance = new LobeApi429AI({ apiKey: 'sk-test-api429' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('registration and defaults', () => {
    it('exports the expected baseURL and provider id', () => {
      expect(params.baseURL).toBe('https://gateway.api429.com/v1');
      expect(params.provider).toBe(ModelProvider.Api429);
    });

    it('registers LobeApi429AI in providerRuntimeMap', () => {
      expect(providerRuntimeMap.api429).toBe(LobeApi429AI);
    });

    it('honors a custom baseURL override', () => {
      const custom = new LobeApi429AI({
        apiKey: 'sk-test-api429',
        baseURL: 'https://gateway.example.com/v1',
      });
      expect(custom.baseURL).toBe('https://gateway.example.com/v1');
    });
  });

  describe('models', () => {
    it('fetches models and preserves bundled API429 specs', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              { id: 'claude-sonnet-5-6', object: 'model', owned_by: 'api429' },
              { id: 'gemini-3.8-flash', object: 'model', owned_by: 'api429' },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models.map((m) => m.id)).toEqual(['claude-sonnet-5-6', 'gemini-3.8-flash']);

      const claude = models.find((m) => m.id === 'claude-sonnet-5-6');
      expect(claude).toMatchObject({
        contextWindowTokens: 1_000_000,
        displayName: 'Claude Sonnet 5.6',
        enabled: true,
        functionCall: true,
        maxOutput: 64_000,
        reasoning: true,
        vision: true,
      });
    });

    it.each([{ data: [] }, {}, { data: null }])(
      'returns an empty list when response payload is %j',
      async (response) => {
        const mockClient = {
          models: {
            list: vi.fn().mockResolvedValue(response),
          },
        };

        const models = await params.models!({ client: mockClient as any });
        expect(models).toEqual([]);
      },
    );
  });
});
