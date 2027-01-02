// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModelScopeModelCard } from './index';
import { LobeModelScopeAI, params } from './index';

const loadModelsMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock('@lobechat/business-model-bank/model-config', () => ({
  loadModels: loadModelsMock,
}));

const defaultBaseURL = 'https://api-inference.modelscope.cn/v1';

// Custom feature tests
describe('LobeModelScopeAI - custom features', () => {
  describe('debug configuration', () => {
    it('should disable debug mode by default', () => {
      delete process.env.DEBUG_MODELSCOPE_CHAT_COMPLETION;
      const result = params.debug.chatCompletion();
      expect(result).toBe(false);
    });

    it('should enable debug mode when env is set to 1', () => {
      process.env.DEBUG_MODELSCOPE_CHAT_COMPLETION = '1';
      const result = params.debug.chatCompletion();
      expect(result).toBe(true);
    });

    it('should disable debug mode when env is not 1', () => {
      process.env.DEBUG_MODELSCOPE_CHAT_COMPLETION = '0';
      const result = params.debug.chatCompletion();
      expect(result).toBe(false);
    });
  });

  describe('models function', () => {
    let mockClient: any;

    beforeEach(() => {
      mockClient = {
        models: {
          list: vi.fn(),
        },
      };
    });

    it('should fetch and process models successfully', async () => {
      const mockModelData: ModelScopeModelCard[] = [
        {
          id: 'qwen2-7b-instruct',
          object: 'model',
          created: 1234567890,
          owned_by: 'qwen',
        },
        {
          id: 'qwen2.5-72b-instruct',
          object: 'model',
          created: 1234567891,
          owned_by: 'qwen',
        },
      ];

      mockClient.models.list.mockResolvedValue({
        data: mockModelData,
      });

      const models = await params.models({ client: mockClient });

      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(models).toBeDefined();
      expect(Array.isArray(models)).toBe(true);
    });

    it('should handle empty model list', async () => {
      mockClient.models.list.mockResolvedValue({
        data: [],
      });

      const models = await params.models({ client: mockClient });

      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(models).toBeDefined();
      expect(Array.isArray(models)).toBe(true);
      expect(models).toHaveLength(0);
    });

    it('should handle missing data field', async () => {
      mockClient.models.list.mockResolvedValue({});

      const models = await params.models({ client: mockClient });

      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
      expect(models).toBeDefined();
      expect(Array.isArray(models)).toBe(true);
      expect(models).toHaveLength(0);
    });

    it('should handle API errors gracefully', async () => {
      const mockError = new Error('API Error');
      mockClient.models.list.mockRejectedValue(mockError);

      await expect(params.models({ client: mockClient })).rejects.toThrow('API Error');
      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
    });

    it('should handle network errors', async () => {
      const networkError = new Error('Network timeout');
      mockClient.models.list.mockRejectedValue(networkError);

      await expect(params.models({ client: mockClient })).rejects.toThrow('Network timeout');
    });

    it('should handle invalid API key errors', async () => {
      const authError = new Error('Invalid API key');
      mockClient.models.list.mockRejectedValue(authError);

      await expect(params.models({ client: mockClient })).rejects.toThrow('Invalid API key');
    });

    it('should process models with processMultiProviderModelList', async () => {
      const mockModelData: ModelScopeModelCard[] = [
        {
          id: 'qwen-plus',
          object: 'model',
          created: 1234567890,
          owned_by: 'qwen',
        },
        {
          id: 'qwen-turbo',
          object: 'model',
          created: 1234567891,
          owned_by: 'qwen',
        },
      ];

      mockClient.models.list.mockResolvedValue({
        data: mockModelData,
      });

      const models = await params.models({ client: mockClient });

      expect(models).toBeDefined();
      expect(Array.isArray(models)).toBe(true);
      // processMultiProviderModelList should process the models
      expect(mockClient.models.list).toHaveBeenCalledTimes(1);
    });

    it('should handle models with different owned_by values', async () => {
      const mockModelData: ModelScopeModelCard[] = [
        {
          id: 'model-1',
          object: 'model',
          created: 1234567890,
          owned_by: 'provider-1',
        },
        {
          id: 'model-2',
          object: 'model',
          created: 1234567891,
          owned_by: 'provider-2',
        },
      ];

      mockClient.models.list.mockResolvedValue({
        data: mockModelData,
      });

      const models = await params.models({ client: mockClient });

      expect(models).toBeDefined();
      expect(Array.isArray(models)).toBe(true);
    });
  });

  describe('runtime instantiation', () => {
    it('should create runtime instance with default config', () => {
      const instance = new LobeModelScopeAI({ apiKey: 'test_api_key' });
      expect(instance).toBeDefined();
      expect(instance.baseURL).toBe(defaultBaseURL);
    });

    it('should create runtime instance with custom baseURL', () => {
      const customBaseURL = 'https://custom.modelscope.cn/v1';
      const instance = new LobeModelScopeAI({
        apiKey: 'test_api_key',
        baseURL: customBaseURL,
      });
      expect(instance).toBeDefined();
      expect(instance.baseURL).toBe(customBaseURL);
    });
  });
});
