// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import { LobeNeuroRoutersAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

vi.mock('../lobehub', () => ({
  LobeHubAI: class LobeHubAI {},
}));

testProvider({
  Runtime: LobeNeuroRoutersAI,
  chatDebugEnv: 'DEBUG_NEUROROUTERS_CHAT_COMPLETION',
  chatModel: 'google/gemini-2.5-flash-lite',
  defaultBaseURL: 'https://neurorouters.com/api/v1',
  provider: ModelProvider.NeuroRouters,
});

describe('LobeNeuroRoutersAI custom features', () => {
  let instance: InstanceType<typeof LobeNeuroRoutersAI>;

  beforeEach(() => {
    instance = new LobeNeuroRoutersAI({ apiKey: 'nr_test_key' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('registration and defaults', () => {
    it('exports the expected baseURL and provider id', () => {
      expect(params.baseURL).toBe('https://neurorouters.com/api/v1');
      expect(params.provider).toBe(ModelProvider.NeuroRouters);
    });

    it('registers LobeNeuroRoutersAI in providerRuntimeMap', () => {
      expect(providerRuntimeMap.neurorouters).toBe(LobeNeuroRoutersAI);
    });

    it('honors a custom baseURL override', () => {
      const custom = new LobeNeuroRoutersAI({
        apiKey: 'nr_test_key',
        baseURL: 'https://gateway.example.com/api/v1',
      });
      expect(custom.baseURL).toBe('https://gateway.example.com/api/v1');
    });
  });

  describe('chat payload forwarding', () => {
    it('preserves tools and non-streaming mode when requested', async () => {
      const completionResponse = {
        choices: [
          {
            finish_reason: 'stop',
            index: 0,
            message: { content: 'ok', role: 'assistant' },
          },
        ],
        created: 1_700_000_000,
        id: 'chatcmpl-test',
        model: 'openai/gpt-4o',
        object: 'chat.completion',
        usage: { completion_tokens: 1, prompt_tokens: 5, total_tokens: 6 },
      };
      vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
        completionResponse as any,
      );

      const tools = [
        {
          function: {
            description: 'Get current weather',
            name: 'get_weather',
            parameters: { properties: { city: { type: 'string' } }, type: 'object' },
          },
          type: 'function' as const,
        },
      ];

      await instance.chat({
        messages: [{ content: 'Weather in Madrid?', role: 'user' }],
        model: 'openai/gpt-4o',
        stream: false,
        tools,
      });

      expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'openai/gpt-4o',
          stream: false,
          tools,
        }),
        expect.any(Object),
      );
    });
  });

  describe('models', () => {
    it('fetches models and preserves bundled NeuroRouters specs', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                created: 1_797_685_330,
                id: 'openai/gpt-4o',
                object: 'model',
                owned_by: 'openai',
              },
              {
                created: 1_797_685_330,
                id: 'anthropic/claude-sonnet-4.5',
                object: 'model',
                owned_by: 'anthropic',
              },
              {
                created: 1_797_685_330,
                id: 'muken/qwen4-35b-a3b-abliterated',
                object: 'model',
                owned_by: 'muken',
              },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models.map((m) => m.id)).toEqual([
        'openai/gpt-4o',
        'anthropic/claude-sonnet-4.5',
        'muken/qwen4-35b-a3b-abliterated',
      ]);

      const gpt4o = models.find((m) => m.id === 'openai/gpt-4o');
      expect(gpt4o).toMatchObject({
        contextWindowTokens: 128_000,
        displayName: 'GPT-4o',
        enabled: true,
        functionCall: true,
        maxOutput: 16_384,
        reasoning: false,
        releasedAt: '2024-05-13',
        vision: true,
      });
      expect(gpt4o?.pricing?.units).toEqual(
        expect.arrayContaining([
          { name: 'textInput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textOutput', rate: 10, strategy: 'fixed', unit: 'millionTokens' },
        ]),
      );

      const claude = models.find((m) => m.id === 'anthropic/claude-sonnet-4.5');
      expect(claude).toMatchObject({
        contextWindowTokens: 1_000_000,
        displayName: 'Claude Sonnet 4.5',
        enabled: true,
        functionCall: true,
        maxOutput: 64_000,
        reasoning: true,
        vision: true,
      });

      const mukenQwen = models.find((m) => m.id === 'muken/qwen4-35b-a3b-abliterated');
      expect(mukenQwen).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'Qwen4 35B A3B Abliterated',
        enabled: true,
        functionCall: true,
        maxOutput: 32_768,
        reasoning: false,
        vision: false,
      });
    });

    it('falls back to auto-detection for additional catalog models returned by /v1/models', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              { id: 'openai/gpt-4o-mini', object: 'model', owned_by: 'openai' },
              { id: '', object: 'model' },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models).toHaveLength(1);
      expect(models[0].id).toBe('openai/gpt-4o-mini');
      expect(models[0].type).toBe('chat');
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

    it('propagates API errors when listing models fails', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockRejectedValue(new Error('Unauthorized')),
        },
      };

      await expect(params.models!({ client: mockClient as any })).rejects.toThrow('Unauthorized');
    });
  });
});
