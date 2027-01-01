// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeOrvadoAI, ORVADO_BASE_URL, params } from './index';

testProvider({
  Runtime: LobeOrvadoAI,
  bizErrorType: 'ProviderBizError',
  chatDebugEnv: 'DEBUG_ORVADO_CHAT_COMPLETION',
  chatModel: 'gpt-4o-mini',
  defaultBaseURL: ORVADO_BASE_URL,
  invalidErrorType: 'InvalidProviderAPIKey',
  provider: ModelProvider.Orvado,
});

describe('LobeOrvadoAI - custom features', () => {
  let instance: InstanceType<typeof LobeOrvadoAI>;

  beforeEach(() => {
    instance = new LobeOrvadoAI({ apiKey: 'test-orvado-key' });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('models', () => {
    it('fetches and processes the Orvado model list', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({
        data: [
          { id: 'claude-opus-5-5' },
          { id: 'gpt-6.1-sol' },
          { id: 'gemini-4-neon' },
          { id: 'gpt-image-2.6-flare' },
        ],
      } as any);

      const models = await instance.models();

      expect(models).toBeDefined();
      expect(models.map((m) => m.id)).toEqual(
        expect.arrayContaining([
          'claude-opus-5-5',
          'gpt-6.1-sol',
          'gemini-4-neon',
          'gpt-image-2.6-flare',
        ]),
      );
    });

    it('returns an empty list when the models payload has no data array', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({} as any);

      const models = await instance.models();

      expect(models).toEqual([]);
    });
  });

  describe('createImage', () => {
    it('calls the OpenAI-compatible images generation endpoint', async () => {
      const generateSpy = vi.spyOn(instance['client'].images, 'generate').mockResolvedValue({
        data: [{ url: 'https://cdn.orvado.dev/generated/test.png' }],
      } as any);

      const result = await instance.createImage({
        model: 'gpt-image-2.6-flare',
        params: {
          prompt: 'A minimalist geometric flower icon',
          size: '1024x1024',
        },
      });

      expect(generateSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          model: 'gpt-image-2.6-flare',
          prompt: 'A minimalist geometric flower icon',
          size: '1024x1024',
        }),
      );
      expect(result.imageUrl).toBe('https://cdn.orvado.dev/generated/test.png');
    });
  });

  describe('debug configuration', () => {
    it('disables debug logging by default and enables it when env is set', () => {
      delete process.env.DEBUG_ORVADO_CHAT_COMPLETION;
      expect(params.debug.chatCompletion()).toBe(false);

      process.env.DEBUG_ORVADO_CHAT_COMPLETION = '1';
      expect(params.debug.chatCompletion()).toBe(true);
      delete process.env.DEBUG_ORVADO_CHAT_COMPLETION;
    });
  });

  describe('API mode routing', () => {
    it('routes Responses API models such as gpt-6.1-sol through responses.create', async () => {
      const responsesSpy = vi
        .spyOn(instance['client'].responses, 'create')
        .mockResolvedValue(new ReadableStream() as any);

      const res = await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model: 'gpt-6.1-sol',
      });

      expect(responsesSpy).toHaveBeenCalled();
      expect(res).toBeInstanceOf(Response);
    });
  });
});
