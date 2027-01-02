// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { AgentRuntimeErrorType } from '../../types/error';
import { LobeModelPopAI, params } from './index';

testProvider({
  Runtime: LobeModelPopAI,
  provider: ModelProvider.ModelPop,
  defaultBaseURL: 'https://modelpop.dev/v1',
  chatDebugEnv: 'DEBUG_MODELPOP_CHAT_COMPLETION',
  chatModel: 'claude-sonnet-5',
  invalidErrorType: 'InvalidProviderAPIKey',
  bizErrorType: 'ProviderBizError',
  test: {
    skipAPICall: true,
    skipErrorHandle: true,
  },
});

describe('LobeModelPopAI - params', () => {
  it('should have correct baseURL and provider id', () => {
    expect(params.baseURL).toBe('https://modelpop.dev/v1');
    expect(params.provider).toBe(ModelProvider.ModelPop);
  });

  describe('handleError', () => {
    it('should handle 401 error as InvalidProviderAPIKey', () => {
      const error = new Response('Unauthorized', { status: 401 });
      const result = params.chatCompletion?.handleError?.(error);

      expect(result?.errorType).toBe(AgentRuntimeErrorType.InvalidProviderAPIKey);
      expect(result?.error).toBe(401);
    });

    it('should handle error with status property', () => {
      const error = { status: 401, message: 'Unauthorized' };
      const result = params.chatCompletion?.handleError?.(error);

      expect(result?.errorType).toBe(AgentRuntimeErrorType.InvalidProviderAPIKey);
    });

    it('should return undefined for non-401 HTTP statuses so shared mapper handles them', () => {
      const error = new Response('Payload Too Large', { status: 413 });
      const result = params.chatCompletion?.handleError?.(error);

      expect(result).toBeUndefined();
    });

    it('should return undefined for generic errors', () => {
      const error = new Error('Network error');
      const result = params.chatCompletion?.handleError?.(error);

      expect(result).toBeUndefined();
    });
  });

  describe('models', () => {
    it('should preserve ModelPop-specific metadata and pricing over upstream defaults', async () => {
      const mockClient = {
        models: {
          list: async () => ({
            data: [
              { id: 'claude-opus-5-6' },
              { id: 'claude-opus-5' },
              { id: 'gpt-6.2-astra' },
            ],
          }),
        },
      } as any;

      const models = await params.models?.({ client: mockClient });
      const opus56 = models?.find((m) => m.id === 'claude-opus-5-6');
      const opus = models?.find((m) => m.id === 'claude-opus-5');
      const astra = models?.find((m) => m.id === 'gpt-6.2-astra');

      expect(opus56?.contextWindowTokens).toBe(1_000_000);
      expect(opus56?.maxOutput).toBe(128_000);
      expect(opus?.contextWindowTokens).toBe(1_000_000);
      expect(opus?.maxOutput).toBe(128_000);
      expect(astra?.contextWindowTokens).toBe(1_050_000);
    });
  });
});
