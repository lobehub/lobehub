// @vitest-environment node
import { ModelProvider } from 'model-bank';
import { GreenPTProviderCard } from 'model-bank/modelProviders';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { testProvider } from '../../providerTestUtils';
import { LobeGreenPTAI } from './index';

const provider = ModelProvider.GreenPT;
const defaultBaseURL = 'https://api.greenpt.ai/v1';

testProvider({
  Runtime: LobeGreenPTAI,
  provider,
  defaultBaseURL,
  chatDebugEnv: 'DEBUG_GREENPT_CHAT_COMPLETION',
  chatModel: 'deepseek-v4.1-flash-1214',
});

describe('GreenPT provider extensions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('checks a Pro Max key with a plan model and keeps credit-only GLM out of discovery', async () => {
    const instance = new LobeGreenPTAI({ apiKey: 'test' });
    vi.spyOn(instance.client.models, 'list').mockResolvedValue({
      data: [{ id: 'deepseek-v4.1-flash-1214' }, { id: 'glm-5.3-flash' }],
    } as any);

    expect(GreenPTProviderCard.checkModel).toBe('deepseek-v4.1-flash-1214');
    expect((await instance.models()).map(({ id }) => id)).toEqual([
      GreenPTProviderCard.checkModel,
      'glm-5.3-flash',
    ]);
  });

  it('discovers chat, embedding and transcription models with their provider limits', async () => {
    const instance = new LobeGreenPTAI({ apiKey: 'test' });
    vi.spyOn(instance.client.models, 'list').mockResolvedValue({
      data: [
        { id: 'deepseek-v4.1-flash-1214' },
        { id: 'glm-5.4' },
        { id: 'green-embedding' },
        { id: 'green-s' },
        { id: 'green-s-pro' },
        { id: 'qwen3-embedding-8b' },
      ],
    } as any);

    const models = await instance.models();

    expect(models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          contextWindowTokens: 1_000_000,
          id: 'deepseek-v4.1-flash-1214',
          maxOutput: 262_144,
          type: 'chat',
          vision: true,
        }),
        expect.objectContaining({
          contextWindowTokens: 1_000_000,
          id: 'glm-5.4',
          maxOutput: 128_000,
          type: 'chat',
          vision: true,
        }),
        expect.objectContaining({ id: 'green-embedding', type: 'embedding' }),
        expect.objectContaining({ id: 'qwen3-embedding-8b', type: 'embedding' }),
        expect.objectContaining({ id: 'green-s', type: 'asr' }),
        expect.objectContaining({ id: 'green-s-pro', type: 'asr' }),
      ]),
    );
  });

  it('skips decision and reranking endpoints and retiring aliases without hiding current models', async () => {
    const instance = new LobeGreenPTAI({ apiKey: 'test' });
    const active = ['deepseek-v4.1-flash-1017', 'glm-5.3-honey', 'kimi-k3.1-pro', 'green-r'];
    const excluded = [
      'green-rerank',
      'metis',
      'deepseek-v4-flash-0731',
      'deepseek-v4.1-flash',
      'glm-5.2',
      'glm-5.2-honey',
      'glm-5.2-caveman-lite',
      'glm-5.2-ponytail-ultra',
      'kimi-k2.6',
      'kimi-k2.7-code',
      'kimi-k3',
    ];
    vi.spyOn(instance.client.models, 'list').mockResolvedValue({
      data: [...excluded, ...active].map((id) => ({ id })),
    } as any);

    expect((await instance.models()).map(({ id }) => id)).toEqual(active);
  });

  it.each([
    ['deepseek-v4.1-flash-1214', { thinking: { type: 'disabled' } }, 'none'],
    [
      'deepseek-v4.1-flash-1214',
      { reasoning_effort: 'high', thinking: { type: 'enabled' } },
      'high',
    ],
    ['glm-5.4', { reasoning_effort: 'max' }, 'max'],
  ] as const)(
    'sends supported reasoning settings for %s with %j',
    async (model, settings, effort) => {
      const instance = new LobeGreenPTAI({ apiKey: 'test' });
      const create = vi
        .spyOn(instance.client.chat.completions, 'create')
        .mockResolvedValue(new ReadableStream() as any);

      await instance.chat({
        messages: [{ content: 'Hello', role: 'user' }],
        model,
        n: 1,
        presence_penalty: 0,
        ...settings,
      });

      const [request] = create.mock.calls[0];
      expect(request).toMatchObject({ model, reasoning_effort: effort, stream: true });
      expect(request).not.toHaveProperty('thinking');
      expect(request).not.toHaveProperty('presence_penalty');
      expect(request).not.toHaveProperty('n');
    },
  );

  it('keeps reasoning off for structured DeepSeek output', async () => {
    const instance = new LobeGreenPTAI({ apiKey: 'test' });
    const create = vi.spyOn(instance.client.chat.completions, 'create').mockResolvedValue({
      choices: [{ message: { tool_calls: [{ function: { arguments: '{}', name: 'result' } }] } }],
    } as any);

    await instance.generateObject({
      messages: [{ content: 'Return an empty object.', role: 'user' }],
      model: 'deepseek-v4.1-flash-1214',
      schema: { name: 'result', schema: { properties: {}, type: 'object' } },
      thinking: { type: 'disabled' },
    });

    expect(create.mock.calls[0][0]).toMatchObject({ reasoning_effort: 'none' });
  });

  it('transcribes audio through the GreenPT listen endpoint', async () => {
    const instance = new LobeGreenPTAI({ apiKey: 'test-key' });
    const file = new Blob(['audio'], { type: 'audio/wav' });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: {
            channels: [
              { alternatives: [{ transcript: ' First channel ' }] },
              { alternatives: [{ transcript: 'Second channel' }] },
            ],
          },
        }),
        { headers: { 'Content-Type': 'application/json' }, status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(instance.transcribe({ file, language: 'en', model: 'green-s' })).resolves.toEqual({
      text: 'First channel\nSecond channel',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://api.greenpt.ai/v1/listen?model=green-s&language=en'),
      expect.objectContaining({
        body: file,
        headers: {
          'Authorization': 'Bearer test-key',
          'Content-Type': 'audio/wav',
        },
        method: 'POST',
      }),
    );
  });
});
