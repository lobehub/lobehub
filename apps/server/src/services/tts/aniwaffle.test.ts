// @vitest-environment node
/**
 * TTSService → initModelRuntimeFromDB → ModelRuntime → LobeAniwaffleAI → fetch, with only
 * the provider and model rows, the server env and the network mocked, so provider='aniwaffle' runs
 * through the same code a tRPC / OpenAPI request does.
 */
import { inspect } from 'node:util';

import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const providerRow = vi.hoisted(() => ({ current: undefined as any }));
const modelRow = vi.hoisted(() => ({ current: undefined as any }));
const llmConfig = vi.hoisted(() => ({ current: {} as Record<string, string | undefined> }));

vi.mock('@/database/models/aiProvider', () => ({
  AiProviderModel: class {
    getAiProviderById = vi.fn(async () => providerRow.current);
  },
}));
vi.mock('@/database/models/aiModel', () => ({
  AiModelModel: class {
    findByIdAndProvider = vi.fn(async (id: string, providerId: string) =>
      modelRow.current?.id === id && providerId === 'aniwaffle' ? modelRow.current : undefined,
    );
  },
}));
vi.mock('@/envs/llm', () => ({ getLLMConfig: () => llmConfig.current }));
vi.mock('@/business/server/model-runtime', () => ({
  getBusinessModelRuntimeHooks: () => undefined,
}));
vi.mock('@/server/services/llmGenerationTracing/hook', () => ({
  createLLMGenerationTracingHook: () => undefined,
}));
vi.mock('@/server/globalConfig', () => ({ getServerAiProviderConfig: vi.fn() }));

const { INLINE_TTS_MAX_INPUT_CHARACTERS, TTSProviderError, TTSService } = await import('./index');

const AAC = new Uint8Array([0xff, 0xf1, 0x50, 0x80]);

/** 100 ms of quiet 24 kHz mono PCM, as Aniwaffle returns it for `pcm_24000`. */
const pcmResponse = () =>
  new Response(new Uint8Array(4800).fill(1), {
    headers: {
      'content-type': 'audio/pcm;rate=24000;channels=1',
      'x-audio-channels': '1',
      'x-audio-format': 'pcm_24000',
    },
  });

const service = new TTSService({} as any, 'user-1');

describe('TTSService with provider aniwaffle', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    providerRow.current = { keyVaults: { apiKey: 'user-waffle-key' } };
    modelRow.current = undefined;
    llmConfig.current = {};
    vi.stubEnv('ANIWAFFLE_PROXY_URL', '');
    fetchMock = vi.fn(async () => new Response(AAC, { headers: { 'content-type': 'audio/aac' } }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('synthesizes with the key saved in the provider settings and the card default voice', async () => {
    const result = await service.synthesize({
      input: 'おはよう',
      model: 'waffle:0.1-preview',
      params: { emotion: 'happy', format: 'aac' },
      provider: 'aniwaffle',
    });

    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('https://aniwaffle.com/v1/tts');
    expect(init.headers.Authorization).toBe('Bearer user-waffle-key');
    expect(JSON.parse(init.body)).toEqual({
      model: 'waffle:0.1-preview',
      output_format: 'aac_44100_128',
      text: '<happy>おはよう</happy>',
      voice_id: 'builtin_voice_068',
    });

    expect(new Uint8Array(result.audio)).toEqual(AAC);
    expect(result).toMatchObject({ format: 'aac', mimeType: 'audio/aac' });
  });

  it('falls back to ANIWAFFLE_API_KEY and ANIWAFFLE_PROXY_URL when the user saved no key', async () => {
    providerRow.current = undefined;
    llmConfig.current = { ANIWAFFLE_API_KEY: 'server-waffle-key' };
    vi.stubEnv('ANIWAFFLE_PROXY_URL', 'https://jp.aniwaffle.com/v1');
    fetchMock.mockResolvedValueOnce(pcmResponse());

    const result = await service.synthesize({
      input: 'Hi',
      model: 'waffle:0.1-flash-preview',
      provider: 'aniwaffle',
    });

    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('https://jp.aniwaffle.com/v1/tts');
    expect(init.headers.Authorization).toBe('Bearer server-waffle-key');

    // MP3 made from the PCM: a frame sync, then Layer III.
    const mp3 = Buffer.from(result.audio);
    expect(result).toMatchObject({ format: 'mp3', mimeType: 'audio/mpeg' });
    expect([mp3[0], mp3[1] & 0xe6]).toEqual([0xff, 0xe2]);
  });

  it('uses the default voice saved in the settings, for the model it was saved for', async () => {
    modelRow.current = { id: 'waffle:0.1-preview', settings: { ttsVoice: 'builtin_voice_067' } };

    for (const model of ['waffle:0.1-preview', 'waffle:0.1-flash-preview']) {
      await service.synthesize({
        input: 'Hi',
        model,
        params: { format: 'aac' },
        provider: 'aniwaffle',
      });
    }

    const voices = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).voice_id);
    expect(voices).toEqual(['builtin_voice_067', 'builtin_voice_068']);
  });

  it('sends a voice the caller names, such as a cloned one', async () => {
    await service.synthesize({
      input: 'Hi',
      model: 'waffle:0.1-preview',
      params: { format: 'aac' },
      provider: 'aniwaffle',
      voice: 'voice_my_clone',
    });

    expect(JSON.parse((fetchMock.mock.calls[0] as any)[1].body).voice_id).toBe('voice_my_clone');
  });

  it('keeps the key out of the error a client sees', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'unauthorized', detail: 'Bad key user-waffle-key' }), {
        status: 401,
      }),
    );

    const error = await service
      .synthesize({ input: 'Hi', model: 'waffle:0.1-preview', provider: 'aniwaffle' })
      .catch((error_) => error_);

    expect(error.message).toContain('unauthorized: Bad key [redacted]');
    expect(inspect(error, { depth: 9, showHidden: true })).not.toContain('user-waffle-key');
  });

  it('fails with a readable InvalidProviderAPIKey error when no key is configured', async () => {
    providerRow.current = { keyVaults: {} };

    const error = await service
      .synthesize({ input: 'Hi', model: 'waffle:0.1-preview', provider: 'aniwaffle' })
      .catch((e) => e);

    expect(error).toBeInstanceOf(TTSProviderError);
    expect(error.errorType).toBe(AgentRuntimeErrorType.InvalidProviderAPIKey);
    expect(error.message).toBe(
      'Aniwaffle API Key is incorrect or empty, please check your Aniwaffle API Key and try again. Set it in Settings → AI Providers → Aniwaffle, or in the server environment.',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces an upstream 402 as InsufficientQuota with the Waffle code', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'insufficient_credit',
          detail: 'Balance too low',
          retryable: false,
        }),
        { status: 402 },
      ),
    );

    await expect(
      service.synthesize({ input: 'Hi', model: 'waffle:0.1-preview', provider: 'aniwaffle' }),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      message: 'Aniwaffle API error (402): insufficient_credit: Balance too low',
    });
  });

  it('rejects params the Waffle cards do not allow before calling the API', async () => {
    for (const [model, params] of [
      ['waffle:0.1-preview', { speed: 1.2 }],
      ['waffle:0.1-preview', { emotion: 'calm' }],
      ['waffle:0.1-stereo-preview', { format: 'aac' as const }],
    ] as const) {
      await expect(
        service.synthesize({ input: 'Hi', model, params, provider: 'aniwaffle' }),
      ).rejects.toMatchObject({ name: 'TTSRequestError', reason: 'invalid_params' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects input over the inline cap before calling the API', async () => {
    await expect(
      service.synthesize({
        input: 'あ'.repeat(INLINE_TTS_MAX_INPUT_CHARACTERS + 1),
        model: 'waffle:0.1-preview',
        provider: 'aniwaffle',
      }),
    ).rejects.toMatchObject({ name: 'TTSRequestError', reason: 'invalid_params' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
