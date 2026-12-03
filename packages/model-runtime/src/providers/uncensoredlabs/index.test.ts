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
    it('should fetch and process models from /v1/models', async () => {
      const mockClient = {
        apiKey: 'test',
        baseURL: 'https://uncensoredlabs.dev/v1',
        models: {
          list: vi.fn().mockResolvedValue({
            data: [
              { id: 'deepseek-v4.1-flash-1017-abliterated', owned_by: 'DeepSeek' },
              { id: 'glm-5.3-abliterated', owned_by: 'Zhipu AI' },
            ],
          }),
        },
      };

      const models = await params.models({ client: mockClient as any });

      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(Array.isArray(models)).toBe(true);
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
