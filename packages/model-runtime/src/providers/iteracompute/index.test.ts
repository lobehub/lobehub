// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LobeIteraComputeAI, mapIteraComputeModel, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

describe('LobeIteraComputeAI', () => {
  let instance: InstanceType<typeof LobeIteraComputeAI>;

  beforeEach(() => {
    instance = new LobeIteraComputeAI({ apiKey: 'test_api_key' });
    vi.spyOn(instance['client'].chat.completions, 'create').mockResolvedValue(
      new ReadableStream() as any,
    );
  });

  describe('params', () => {
    it('should export expected baseURL and provider', () => {
      expect(params.baseURL).toBe('https://api.iteracompute.com/v1');
      expect(params.provider).toBe(ModelProvider.IteraCompute);
    });

    it('should toggle debug logging via DEBUG_ITERACOMPUTE_CHAT_COMPLETION', () => {
      delete process.env.DEBUG_ITERACOMPUTE_CHAT_COMPLETION;
      expect(params.debug.chatCompletion()).toBe(false);

      process.env.DEBUG_ITERACOMPUTE_CHAT_COMPLETION = '1';
      expect(params.debug.chatCompletion()).toBe(true);
      delete process.env.DEBUG_ITERACOMPUTE_CHAT_COMPLETION;
    });
  });

  describe('mapIteraComputeModel', () => {
    it('should map context window, abilities, and USD/1M pricing from live schema', () => {
      const mapped = mapIteraComputeModel({
        context_window: 1_000_000,
        id: 'anthropic/claude-sonnet-5-5',
        max_output_tokens: 128_000,
        model_disclosure: {
          model_parameters: {
            features: { json_mode: true, reasoning: true, tools: true, vision: true },
          },
        },
        pricing: {
          cache_write: '2.5',
          cached_input: '0.1',
          input: '2',
          output: '10',
          unit: 'per_1m_tokens',
        },
      });

      expect(mapped).toMatchObject({
        contextWindowTokens: 1_000_000,
        functionCall: true,
        id: 'anthropic/claude-sonnet-5-5',
        maxOutput: 128_000,
        pricing: {
          cachedInput: 0.1,
          input: 2,
          output: 10,
          writeCacheInput: 2.5,
        },
        reasoning: true,
        vision: true,
      });
    });
  });

  describe('models', () => {
    it('should fetch and filter token-priced models via client.models.list()', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://api.iteracompute.com/v1',
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              {
                context_window: 1_000_000,
                id: 'Auto',
                max_output_tokens: 128_000,
                pricing: { cached_input: '0.01', input: '0.1', output: '0.5', unit: 'per_1m_tokens' },
              },
              {
                context_window: 1_048_576,
                id: 'gemini/gemini-4-argon',
                max_output_tokens: 65_536,
                pricing: { cached_input: '0.2', input: '4', output: '20', unit: 'per_1m_tokens' },
              },
              {
                id: 'kling/kling-4.0',
                pricing: { input: null, output: null, unit: 'per_1m_tokens' },
              },
            ],
          }),
        },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models.map((m) => m.id)).toEqual(['Auto', 'gemini/gemini-4-argon']);
    });

    it('should handle empty or null data gracefully', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://api.iteracompute.com/v1',
        models: { list: vi.fn().mockResolvedValue({ data: null }) },
      };

      const models = await params.models!({ client: mockClient as any });
      expect(models).toEqual([]);
    });

    it('should propagate API errors', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://api.iteracompute.com/v1',
        models: { list: vi.fn().mockRejectedValue(new Error('Unauthorized')) },
      };

      await expect(params.models!({ client: mockClient as any })).rejects.toThrow('Unauthorized');
    });
  });
});
