// @vitest-environment node
import { gptImage2Schema, ModelProvider } from 'model-bank';
import { orvadoChatModels, orvadoImageModels } from 'model-bank/orvado';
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
    it('preserves Orvado-local image and chat types and metadata before cross-provider inference', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({
        data: [
          { id: 'claude-opus-5-5' },
          { id: 'gpt-6.1-sol' },
          { id: 'gemini-4-neon' },
          { id: 'gpt-image-2.6-flare' },
          { id: 'gpt-image-2.6-sunburst' },
          { id: 'gemini-nano-banana-3' },
          { id: 'gemini-3.1-flash-image' },
          { id: 'gpt-4o' },
        ],
      } as any);

      const models = await instance.models();
      const byId = new Map(models.map((m) => [m.id, m]));

      expect(models.map((m) => m.id)).toEqual([
        'claude-opus-5-5',
        'gpt-6.1-sol',
        'gemini-4-neon',
        'gpt-image-2.6-flare',
        'gpt-image-2.6-sunburst',
        'gemini-nano-banana-3',
        'gemini-3.1-flash-image',
        'gpt-4o',
      ]);

      // Bundled Gemini image models must keep Orvado's 'image' type and image metadata
      // instead of falling back to Google's native 'chat' cards.
      const nanoBanana3Card = orvadoImageModels.find((m) => m.id === 'gemini-nano-banana-3')!;
      const nanoBanana3 = byId.get('gemini-nano-banana-3');
      expect(nanoBanana3).toMatchObject({
        description: nanoBanana3Card.description,
        displayName: 'Nano Banana 3',
        enabled: true,
        id: 'gemini-nano-banana-3',
        parameters: gptImage2Schema,
        pricing: nanoBanana3Card.pricing,
        type: 'image',
      });
      expect(nanoBanana3?.settings).toBeUndefined();
      expect(nanoBanana3?.imageOutput).toBeUndefined();
      expect(nanoBanana3?.reasoning).toBeUndefined();

      const flashImageCard = orvadoImageModels.find((m) => m.id === 'gemini-3.1-flash-image')!;
      const flashImage = byId.get('gemini-3.1-flash-image');
      expect(flashImage).toMatchObject({
        description: flashImageCard.description,
        displayName: 'Nano Banana 2',
        enabled: true,
        id: 'gemini-3.1-flash-image',
        parameters: gptImage2Schema,
        pricing: flashImageCard.pricing,
        releasedAt: '2026-05-28',
        type: 'image',
      });
      expect(flashImage?.settings).toBeUndefined();
      expect(flashImage?.imageOutput).toBeUndefined();

      // Bundled GPT Image models preserve Orvado's image type, parameters, and pricing.
      const gptImageFlareCard = orvadoImageModels.find((m) => m.id === 'gpt-image-2.6-flare')!;
      expect(byId.get('gpt-image-2.6-flare')).toMatchObject({
        displayName: 'GPT Image 2.6 Flare',
        enabled: true,
        id: 'gpt-image-2.6-flare',
        parameters: gptImageFlareCard.parameters,
        pricing: gptImageFlareCard.pricing,
        releasedAt: '2026-11-04',
        type: 'image',
      });

      const gptImageSunburstCard = orvadoImageModels.find(
        (m) => m.id === 'gpt-image-2.6-sunburst',
      )!;
      expect(byId.get('gpt-image-2.6-sunburst')).toMatchObject({
        displayName: 'GPT Image 2.6 Sunburst',
        enabled: true,
        id: 'gpt-image-2.6-sunburst',
        parameters: gptImageSunburstCard.parameters,
        pricing: gptImageSunburstCard.pricing,
        releasedAt: '2026-11-04',
        type: 'image',
      });

      // Bundled chat models preserve Orvado's chat type, abilities, limits, and pricing.
      const claudeCard = orvadoChatModels.find((m) => m.id === 'claude-opus-5-5')!;
      expect(byId.get('claude-opus-5-5')).toMatchObject({
        contextWindowTokens: claudeCard.contextWindowTokens,
        displayName: 'Claude Opus 5.5',
        enabled: true,
        functionCall: true,
        id: 'claude-opus-5-5',
        maxOutput: claudeCard.maxOutput,
        pricing: claudeCard.pricing,
        reasoning: true,
        type: 'chat',
        vision: true,
      });

      const gpt61Card = orvadoChatModels.find((m) => m.id === 'gpt-6.1-sol')!;
      expect(byId.get('gpt-6.1-sol')).toMatchObject({
        contextWindowTokens: gpt61Card.contextWindowTokens,
        displayName: 'GPT-6.1 Sol',
        enabled: true,
        functionCall: true,
        id: 'gpt-6.1-sol',
        maxOutput: gpt61Card.maxOutput,
        pricing: gpt61Card.pricing,
        reasoning: true,
        type: 'chat',
        vision: true,
      });

      const gemini4Card = orvadoChatModels.find((m) => m.id === 'gemini-4-neon')!;
      expect(byId.get('gemini-4-neon')).toMatchObject({
        contextWindowTokens: gemini4Card.contextWindowTokens,
        displayName: 'Gemini 4 Neon',
        enabled: true,
        functionCall: true,
        id: 'gemini-4-neon',
        maxOutput: gemini4Card.maxOutput,
        pricing: gemini4Card.pricing,
        reasoning: true,
        type: 'chat',
        video: true,
        vision: true,
      });

      // Unbundled remote models still fall back to cross-provider inference.
      expect(byId.get('gpt-4o')).toMatchObject({
        enabled: false,
        functionCall: true,
        id: 'gpt-4o',
        type: 'chat',
        vision: true,
      });
    });

    it('preserves image type and parameters for every bundled Orvado image model', async () => {
      vi.spyOn(instance['client'].models, 'list').mockResolvedValue({
        data: orvadoImageModels.map((model) => ({ id: model.id })),
      } as any);

      const models = await instance.models();

      expect(models).toHaveLength(orvadoImageModels.length);
      for (const expected of orvadoImageModels) {
        const fetched = models.find((m) => m.id === expected.id);
        expect(fetched).toMatchObject({
          displayName: expected.displayName,
          enabled: expected.enabled,
          id: expected.id,
          parameters: expected.parameters,
          pricing: expected.pricing,
          type: 'image',
        });
      }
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
