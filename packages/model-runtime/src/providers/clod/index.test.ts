// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { describe, expect, it, vi } from 'vitest';

import { params } from './index';

const listModels = (data: unknown) =>
  params.models!({ client: { models: { list: vi.fn().mockResolvedValue({ data }) } } as any });

describe('LobeCLoDAI', () => {
  it('uses the CLōD OpenAI-compatible base URL and provider id', () => {
    expect(params.baseURL).toBe('https://api.clod.io/v1');
    expect(params.provider).toBe(ModelProvider.CLoD);
  });

  describe('models', () => {
    it('maps bundled chat models to their catalog metadata', async () => {
      const models = await listModels([
        {
          context_length: 262_144,
          id: 'clod/qwen3p5-9b',
          modality: 'chat',
          supports_reasoning: true,
          supports_tools: true,
          supports_vision: true,
        },
      ]);

      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({
        contextWindowTokens: 262_144,
        displayName: 'Qwen 3.5 9B',
        functionCall: true,
        id: 'clod/qwen3p5-9b',
        reasoning: true,
        type: 'chat',
        vision: true,
      });
      expect(models[0].pricing?.units).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'textInput', unit: 'millionTokens' }),
        ]),
      );
    });

    it('keeps embedding models as embeddings', async () => {
      const models = await listModels([
        { context_length: 8192, id: 'clod/bge-m3', modality: 'embedding' },
      ]);

      expect(models).toHaveLength(1);
      expect(models[0]).toMatchObject({ id: 'clod/bge-m3', type: 'embedding' });
    });

    it('drops image, video, speech and music models from the chat model list', async () => {
      const models = await listModels([
        { id: 'clod/flux-1-schnell', modality: 'image' },
        { id: 'clod/dreamina-seedance-2-6-261215', modality: 'video' },
        { id: 'clod/whisper-large-v3', modality: 'stt' },
        { id: 'clod/cartesia-sonic', modality: 'tts' },
        { id: 'clod/ace-step-music', modality: 'music' },
        { id: 'clod/trinity-mini', modality: 'chat' },
      ]);

      expect(models.map((m) => m.id)).toEqual(['clod/trinity-mini']);
    });

    it('falls back to detection for unknown future models without a modality', async () => {
      const models = await listModels([{ id: 'clod/future-chat-model' }]);

      expect(models).toHaveLength(1);
      expect(models[0].id).toBe('clod/future-chat-model');
    });

    it.each([{ data: [] }, {}, { data: null }])(
      'returns an empty list when response payload is %j',
      async (response) => {
        const models = await params.models!({
          client: { models: { list: vi.fn().mockResolvedValue(response) } } as any,
        });
        expect(models).toEqual([]);
      },
    );

    it('propagates API errors when listing models fails', async () => {
      await expect(
        params.models!({
          client: { models: { list: vi.fn().mockRejectedValue(new Error('Unauthorized')) } } as any,
        }),
      ).rejects.toThrow('Unauthorized');
    });
  });
});
