// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { cloneQwenVoice, resolveQwenCloneVoiceURL } from './cloneVoice';

const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);

describe('resolveQwenCloneVoiceURL', () => {
  it('appends /v1/voices/clone when baseURL has no /v1 suffix', () => {
    expect(resolveQwenCloneVoiceURL('https://worker.modal.run/')).toBe(
      'https://worker.modal.run/v1/voices/clone',
    );
  });

  it('reuses existing /v1 suffix without duplicating it', () => {
    expect(resolveQwenCloneVoiceURL('https://worker.modal.run/v1/')).toBe(
      'https://worker.modal.run/v1/voices/clone',
    );
  });
});

describe('cloneQwenVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uploads multipart audio with optional flags and reports preview text usage', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          demo_audio: 'data:audio/mpeg;base64,SUQz',
          model: 'qwen3-tts-1.7b',
          name: 'Anya',
          voice_id: 'qwen3_abc12345',
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 },
      ),
    );

    const onUsage = vi.fn();
    const res = await cloneQwenVoice(
      {
        audio,
        fileName: 'sample.mp3',
        mimeType: 'audio/mpeg',
        model: 'qwen3-tts-1.7b',
        name: 'Anya',
        normalizeVolume: true,
        removeBackgroundNoise: true,
        text: '你好世界',
        voiceId: 'qwen3_custom_01',
      },
      {
        apiKey: 'secret-token',
        baseURL: 'https://worker.modal.run/v1',
        onUsage,
        provider: 'qwen',
      },
    );

    expect(res).toMatchObject({
      demoAudio: 'data:audio/mpeg;base64,SUQz',
      model: 'qwen3-tts-1.7b',
      name: 'Anya',
      voiceId: 'qwen3_abc12345',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://worker.modal.run/v1/voices/clone');
    expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer secret-token');

    const form = init?.body as FormData;
    expect(form.get('name')).toBe('Anya');
    expect(form.get('text')).toBe('你好世界');
    expect(form.get('voice_id')).toBe('qwen3_custom_01');
    expect(form.get('remove_background_noise')).toBe('true');
    expect(form.get('normalize_volume')).toBe('true');
    expect(form.get('file')).toBeInstanceOf(Blob);

    expect(onUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        cost: expect.any(Number),
        inputCharacters: 4,
      }),
    );
  });

  it('maps HTTP 401 to InvalidProviderAPIKey', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Invalid Bearer token' }), {
        headers: { 'content-type': 'application/json' },
        status: 401,
      }),
    );

    await expect(
      cloneQwenVoice(
        { audio, name: 'Unauthorized' },
        { apiKey: 'bad-key', baseURL: 'https://worker.modal.run', provider: 'lobehub' },
      ),
    ).rejects.toMatchObject({
      error: expect.objectContaining({ message: expect.stringContaining('Invalid Bearer token') }),
      errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
      provider: 'lobehub',
    });
  });

  it('throws ProviderBizError when worker returns no voice_id', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ name: 'MissingId' }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      }),
    );

    await expect(
      cloneQwenVoice(
        { audio, name: 'MissingId' },
        { apiKey: 'ok', baseURL: 'https://worker.modal.run', provider: 'lobehub' },
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderBizError,
      provider: 'lobehub',
    });
  });
});
