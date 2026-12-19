// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { providerRuntimeMap } from '../../runtimeMap';
import { LobeNodeHelixAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

vi.mock('../lobehub', () => ({
  LobeHubAI: class LobeHubAI {},
}));

testProvider({
  Runtime: LobeNodeHelixAI,
  chatDebugEnv: 'DEBUG_NODEHELIX_CHAT_COMPLETION',
  chatModel: 'deepseek-v4.1-flash',
  defaultBaseURL: 'https://nodehelix.io/api/v1',
  provider: ModelProvider.NodeHelix,
});

describe('LobeNodeHelixAI - custom features', () => {
  let instance: InstanceType<typeof LobeNodeHelixAI>;

  beforeEach(() => {
    instance = new LobeNodeHelixAI({ apiKey: 'nh_sk_test' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('registration and defaults', () => {
    it('exports the expected baseURL and provider id', () => {
      expect(params.baseURL).toBe('https://nodehelix.io/api/v1');
      expect(params.provider).toBe(ModelProvider.NodeHelix);
    });

    it('registers LobeNodeHelixAI in providerRuntimeMap', () => {
      expect(providerRuntimeMap.nodehelix).toBe(LobeNodeHelixAI);
    });

    it('honors a custom baseURL override', () => {
      const custom = new LobeNodeHelixAI({
        apiKey: 'nh_sk_test',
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
        model: 'deepseek-v4.1-flash',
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
        messages: [{ content: 'Weather in Jakarta?', role: 'user' }],
        model: 'deepseek-v4.1-flash',
        stream: false,
        tools,
      });

      expect(instance['client'].chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'deepseek-v4.1-flash',
          stream: false,
          tools,
        }),
        expect.any(Object),
      );
    });
  });

  describe('models', () => {
    it('fetches chat models, preserves NodeHelix specs, and filters out image/video models', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                created: 1_797_685_330,
                id: 'deepseek-v4.1-flash',
                object: 'model',
                owned_by: 'nodehelix/deepseek',
              },
              {
                created: 1_797_685_330,
                id: 'glm-5.4',
                object: 'model',
                owned_by: 'nodehelix/zhipu-glm',
              },
              {
                created: 1_797_685_330,
                id: 'seed-2.1-turbo',
                object: 'model',
                owned_by: 'nodehelix/seed',
              },
              {
                created: 1_797_685_330,
                id: 'seedream-5.5',
                object: 'model',
                owned_by: 'nodehelix/seedream',
              },
              {
                created: 1_797_685_330,
                id: 'seedance-2.5',
                object: 'model',
                owned_by: 'nodehelix/seedance',
              },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models.map((m) => m.id)).toEqual(['deepseek-v4.1-flash', 'glm-5.4', 'seed-2.1-turbo']);

      const deepseek = models.find((m) => m.id === 'deepseek-v4.1-flash');
      expect(deepseek).toMatchObject({
        contextWindowTokens: 1_024_000,
        displayName: 'DeepSeek V4.1 Flash',
        enabled: true,
        functionCall: true,
        maxOutput: 32_768,
        reasoning: false,
        vision: true,
      });
      expect(deepseek?.releasedAt).toBeUndefined();
      expect(deepseek?.pricing?.units).toEqual(
        expect.arrayContaining([
          { name: 'textInput', rate: 0.21, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textOutput', rate: 0.84, strategy: 'fixed', unit: 'millionTokens' },
          { name: 'textInput_cacheRead', rate: 0.0042, strategy: 'fixed', unit: 'millionTokens' },
        ]),
      );

      const glm = models.find((m) => m.id === 'glm-5.4');
      expect(glm).toMatchObject({
        contextWindowTokens: 1_024_000,
        displayName: 'GLM 5.4',
        enabled: true,
        functionCall: true,
        maxOutput: 32_768,
        reasoning: true,
        search: false,
        video: false,
        vision: true,
      });
    });

    it('falls back to auto-detection for unknown future chat models', async () => {
      const mockClient = {
        models: {
          list: vi.fn().mockResolvedValue({
            data: [{ id: 'deepseek-v5-preview', object: 'model', owned_by: 'nodehelix/deepseek' }],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models).toHaveLength(1);
      expect(models[0].id).toBe('deepseek-v5-preview');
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
