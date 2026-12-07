// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeUncensoredLabsAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

describe('LobeUncensoredLabsAI', () => {
  let instance: InstanceType<typeof LobeUncensoredLabsAI>;

  beforeEach(() => {
    instance = new LobeUncensoredLabsAI({ apiKey: 'test_api_key' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('params export', () => {
    it('should export expected provider and baseURL', () => {
      expect(params.provider).toBe(ModelProvider.UncensoredLabs);
      expect(params.baseURL).toBe('https://uncensoredlabs.dev/v1');
    });
  });

  describe('models fetcher', () => {
    it('should normalize fetched /v1/models metadata (limits, displayName, abilities, pricing, reasoningEffort)', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://uncensoredlabs.dev/v1',
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                capabilities: ['text', 'streaming', 'tools', 'images'],
                context_length: 1_048_576,
                description: 'Abliterated model weights.',
                id: 'custom-new-abliterated',
                max_output_tokens: 131_072,
                name: 'Custom New Abliterated',
                pricing: {
                  cached_nano_per_million: '19000000',
                  input_nano_per_million: '120000000',
                  output_nano_per_million: '450000000',
                },
                reasoning_efforts: ['max', 'none', 'high', 'low', 'unsupported', 'low'],
              },
              {
                capabilities: ['text', 'streaming', 'tools'],
                context_length: 1_048_576,
                id: 'glm-5.3-abliterated',
                max_output_tokens: 262_144,
                name: 'GLM-5.3 Abliterated Updated',
                reasoning_efforts: ['low', 'high', 'max'],
              },
              {
                capabilities: ['text', 'streaming'],
                context_length: 131_072,
                id: 'non-reasoning-custom',
                max_output_tokens: 16_384,
                name: 'Non Reasoning Custom',
                reasoning_efforts: ['none'],
              },
            ],
          }),
        },
      };

      const models = await params.models({ client: mockClient as any });

      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(models).toHaveLength(3);
      expect(models[0]).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'Custom New Abliterated',
        functionCall: true,
        id: 'custom-new-abliterated',
        maxOutput: 131_072,
        reasoning: true,
        settings: {
          reasoningEffort: {
            levels: ['none', 'low', 'high', 'max'],
          },
        },
        vision: true,
      });
      expect(models[0]?.pricing?.units).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'textInput', rate: 0.12 }),
          expect.objectContaining({ name: 'textOutput', rate: 0.45 }),
          expect.objectContaining({ name: 'textInput_cacheRead', rate: 0.019 }),
        ]),
      );
      expect(models[1]).toMatchObject({
        contextWindowTokens: 1_048_576,
        displayName: 'GLM-5.3 Abliterated Updated',
        functionCall: true,
        id: 'glm-5.3-abliterated',
        maxOutput: 262_144,
        reasoning: true,
        settings: {
          reasoningEffort: {
            levels: ['low', 'high', 'max'],
          },
        },
        vision: false,
      });
      expect(models[2]).toMatchObject({
        contextWindowTokens: 131_072,
        displayName: 'Non Reasoning Custom',
        functionCall: false,
        id: 'non-reasoning-custom',
        maxOutput: 16_384,
        reasoning: false,
        vision: false,
      });
      expect(models[2]?.settings?.reasoningEffort).toBeUndefined();
    });

    it('should handle empty model list', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://uncensoredlabs.dev/v1',
        models: {
          list: vi.fn().mockResolvedValue({ data: [] }),
        },
      };

      const models = await params.models({ client: mockClient as any });
      expect(models).toEqual([]);
    });
  });

  describe('chat requests', () => {
    it('should handle streaming chat completion requests', async () => {
      const response = await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'deepseek-v4.1-flash-1017-abliterated',
        stream: true,
      });

      expect(response).toBeInstanceOf(Response);
    });
  });
});
