// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRouterRuntime } from './createRuntime';

const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);

describe('RouterRuntime cloneVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips openai gateway channels and routes voice cloning to the native minimax channel with attempt identity', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            base_resp: { status_code: 0, status_msg: 'success' },
            file: { file_id: 'file-123' },
          }),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            base_resp: { status_code: 0, status_msg: 'success' },
            demo_audio: 'https://example.com/demo.mp3',
          }),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        ),
      );

    const Router = createRouterRuntime({
      id: 'lobehub',
      routers: [
        {
          apiType: 'minimax',
          id: 'minimax-speech',
          models: ['speech-2.8-turbo'],
          options: [
            {
              apiKey: 'gateway-key',
              apiType: 'openai',
              baseURL: 'https://gateway.example/v1',
              id: 'gw-1',
            },
            {
              apiKey: 'mm-key',
              apiType: 'minimax',
              baseURL: 'https://api.minimax.io/v1',
              id: 'mm-1',
            },
          ],
        },
      ],
    });

    const onUsage = vi.fn();
    const runtime = new Router({});
    const res = await runtime.cloneVoice!(
      {
        audio,
        fileName: 'ref.mp3',
        mimeType: 'audio/mpeg',
        model: 'speech-2.8-turbo',
        name: 'Hero',
        text: '你好',
        voiceId: 'HeroVoice123',
      },
      { onUsage },
    );

    expect(res).toMatchObject({
      demoAudio: 'https://example.com/demo.mp3',
      model: 'speech-2.8-turbo',
      name: 'Hero',
      voiceId: 'HeroVoice123',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.minimax.io/v1/files/upload');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.minimax.io/v1/voice_clone');
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 4 }), {
      routeAttempt: expect.objectContaining({ channelId: 'mm-1', routerId: 'minimax-speech' }),
    });
  });

  it('routes apiType fishaudio through the Fish Audio runtime with the channel key', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ _id: 'fish-voice-42', title: 'FishHero' }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      }),
    );

    const Router = createRouterRuntime({
      id: 'lobehub',
      routers: [
        {
          apiType: 'fishaudio',
          id: 'fish-speech',
          models: ['s2.1-pro'],
          options: { apiKey: 'fish-key', baseURL: 'https://api.fish.audio', id: 'fish-1' },
        },
      ],
    });

    const runtime = new Router({});
    const res = await runtime.cloneVoice!({
      audio,
      fileName: 'ref.mp3',
      mimeType: 'audio/mpeg',
      model: 's2.1-pro',
      name: 'FishHero',
    });

    expect(res).toMatchObject({ name: 'FishHero', voiceId: 'fish-voice-42' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.fish.audio/model');
  });

  it('skips openai gateway channels and routes voice cloning and synthesis to a fal channel for MiniMax speech models', async () => {
    const falClientModule = await import('@fal-ai/client');
    const upload = vi.fn().mockResolvedValue('https://v3.fal.media/files/ref.mp3');
    const subscribe = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          audio: { url: 'https://v3b.fal.media/files/demo.mp3' },
          custom_voice_id: 'fal_voice_88',
        },
        requestId: 'req-fal-1',
      })
      .mockResolvedValueOnce({
        data: {
          audio: { url: 'https://v3b.fal.media/files/synth.mp3' },
          duration_ms: 800,
        },
        requestId: 'req-fal-2',
      });
    vi.spyOn(falClientModule, 'createFalClient').mockReturnValue({
      storage: { upload },
      subscribe,
    } as any);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(audio, { headers: { 'content-type': 'audio/mpeg' }, status: 200 }),
    );

    const Router = createRouterRuntime({
      id: 'lobehub',
      routers: [
        {
          apiType: 'openai',
          id: 'minimax-speech',
          models: ['speech-2.8-turbo'],
          options: [
            {
              apiKey: 'fal-key',
              apiType: 'fal',
              id: 'fal',
            },
            {
              apiKey: 'openrouter-key',
              baseURL: 'https://openrouter.ai/api/v1',
              id: 'openrouter',
            },
          ],
        },
      ],
    });

    const onUsage = vi.fn();
    const runtime = new Router({});
    const res = await runtime.cloneVoice!(
      {
        audio,
        fileName: 'ref.mp3',
        mimeType: 'audio/mpeg',
        model: 'speech-2.8-turbo',
        name: 'FalHero',
        text: '你好',
      },
      { onUsage },
    );

    expect(res).toMatchObject({
      demoAudio: 'https://v3b.fal.media/files/demo.mp3',
      model: 'speech-2.8-turbo',
      name: 'FalHero',
      voiceId: 'fal_voice_88',
    });
    expect(subscribe).toHaveBeenNthCalledWith(
      1,
      'fal-ai/minimax/voice-clone',
      expect.objectContaining({
        input: {
          audio_url: 'https://v3.fal.media/files/ref.mp3',
          model: 'speech-02-turbo',
          text: '你好',
        },
      }),
    );
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 4 }), {
      routeAttempt: expect.objectContaining({ channelId: 'fal', routerId: 'minimax-speech' }),
    });

    const ttsUsage = vi.fn();
    const synth = await runtime.textToSpeech!(
      {
        input: '测试语音',
        model: 'speech-2.8-turbo',
        voice: res.voiceId,
      },
      { onUsage: ttsUsage },
    );

    expect(new Uint8Array(synth.audio)).toEqual(audio);
    expect(subscribe).toHaveBeenNthCalledWith(
      2,
      'fal-ai/minimax/speech-2.8-turbo',
      expect.objectContaining({
        input: expect.objectContaining({
          prompt: '测试语音',
          voice_setting: { voice_id: 'fal_voice_88' },
        }),
      }),
    );
    expect(ttsUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 8 }), {
      routeAttempt: expect.objectContaining({ channelId: 'fal', routerId: 'minimax-speech' }),
    });
  });

  it('routes apiType qwen through Qwen3-TTS worker for both cloneVoice and textToSpeech with attempt identity', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            demo_audio: 'data:audio/mpeg;base64,SUQz',
            model: 'qwen3-tts-1.7b',
            name: 'QwenHero',
            voice_id: 'qwen3_voice_99',
          }),
          { headers: { 'content-type': 'application/json' }, status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(audio, { headers: { 'content-type': 'audio/mpeg' }, status: 200 }),
      );

    const Router = createRouterRuntime({
      id: 'lobehub',
      routers: [
        {
          apiType: 'qwen',
          id: 'qwen3-tts',
          models: ['qwen3-tts-1.7b'],
          options: {
            apiKey: 'qwen3-worker-key',
            baseURL: 'https://qwen3.worker.example/v1',
            id: 'qwen3-modal-1',
          },
        },
      ],
    });

    const onCloneUsage = vi.fn();
    const runtime = new Router({});
    const cloned = await runtime.cloneVoice!(
      {
        audio,
        fileName: 'ref.mp3',
        mimeType: 'audio/mpeg',
        model: 'qwen3-tts-1.7b',
        name: 'QwenHero',
        normalizeVolume: true,
        removeBackgroundNoise: true,
        text: '你好',
      },
      { onUsage: onCloneUsage },
    );

    expect(cloned).toMatchObject({
      demoAudio: 'data:audio/mpeg;base64,SUQz',
      model: 'qwen3-tts-1.7b',
      name: 'QwenHero',
      voiceId: 'qwen3_voice_99',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('https://qwen3.worker.example/v1/voices/clone');
    expect(onCloneUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 2 }), {
      routeAttempt: expect.objectContaining({ channelId: 'qwen3-modal-1', routerId: 'qwen3-tts' }),
    });

    const onTtsUsage = vi.fn();
    const synth = await runtime.textToSpeech!(
      {
        input: '测试语音',
        model: 'qwen3-tts-1.7b',
        voice: cloned.voiceId,
      },
      { onUsage: onTtsUsage },
    );

    expect(new Uint8Array(synth.audio)).toEqual(audio);
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://qwen3.worker.example/v1/audio/speech');
    expect(onTtsUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 4 }), {
      routeAttempt: expect.objectContaining({ channelId: 'qwen3-modal-1', routerId: 'qwen3-tts' }),
    });
  });

  it('throws CapabilityNotSupported when no channel supports voice cloning', async () => {
    const Router = createRouterRuntime({
      id: 'lobehub',
      routers: [
        {
          apiType: 'openai',
          id: 'openai-tts',
          models: ['tts-1'],
          options: { apiKey: 'oa-key', id: 'oa-1' },
        },
      ],
    });

    const runtime = new Router({});

    await expect(
      runtime.cloneVoice!({
        audio,
        model: 'tts-1',
        name: 'Unsupported',
      }),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.CapabilityNotSupported,
      provider: 'lobehub',
    });
  });
});
