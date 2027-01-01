// @vitest-environment node
import type { FalClient } from '@fal-ai/client';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildFalMiniMaxSpeechInput,
  cloneFalVoice,
  createFalSpeech,
  FAL_MINIMAX_VOICE_CLONE_ENDPOINT,
  isFalMiniMaxSpeechModel,
  resolveFalSpeechEndpoint,
  resolveFalVoiceClonePreviewModel,
} from './createSpeech';

const sampleAudio = new Uint8Array([0xff, 0xfb, 0x90, 0x64]);

const createMockFalClient = () => {
  const subscribe = vi.fn();
  const upload = vi.fn();
  return {
    client: {
      storage: { upload },
      subscribe,
    } as unknown as FalClient,
    subscribe,
    upload,
  };
};

describe('fal MiniMax speech helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('detects MiniMax speech models and endpoints', () => {
    expect(isFalMiniMaxSpeechModel('speech-2.8-turbo')).toBe(true);
    expect(isFalMiniMaxSpeechModel('speech-2.8-hd')).toBe(true);
    expect(isFalMiniMaxSpeechModel('fal-ai/minimax/speech-2.8-turbo')).toBe(true);
    expect(isFalMiniMaxSpeechModel('fal-ai/minimax/voice-clone')).toBe(true);
    expect(isFalMiniMaxSpeechModel('eleven_v4')).toBe(false);
    expect(isFalMiniMaxSpeechModel('s2.1-pro')).toBe(false);
  });

  it('resolves bare and mapped MiniMax speech endpoints', () => {
    expect(resolveFalSpeechEndpoint('speech-2.8-turbo')).toBe('fal-ai/minimax/speech-2.8-turbo');
    expect(resolveFalSpeechEndpoint('minimax/speech-2.8-hd')).toBe('fal-ai/minimax/speech-2.8-hd');
    expect(
      resolveFalSpeechEndpoint('speech-2.8-turbo', {
        modelIdMapping: { 'speech-2.8-turbo': 'fal-ai/minimax/speech-2.8-hd' },
      }),
    ).toBe('fal-ai/minimax/speech-2.8-hd');
  });

  it('maps speech-2.8-* models onto fal voice-clone preview enum values', () => {
    expect(resolveFalVoiceClonePreviewModel('speech-2.8-turbo')).toBe('speech-02-turbo');
    expect(resolveFalVoiceClonePreviewModel('speech-2.8-hd')).toBe('speech-02-hd');
    expect(resolveFalVoiceClonePreviewModel('speech-01-turbo')).toBe('speech-01-turbo');
  });

  it('uses prompt for speech-2.8-* and text for speech-02-*', () => {
    const turbo = buildFalMiniMaxSpeechInput(
      {
        input: '你好世界',
        model: 'speech-2.8-turbo',
        params: {
          emotion: 'happy',
          format: 'mp3',
          pitch: 2,
          sampleRate: 32_000,
          speed: 1.1,
          volume: 1.2,
        },
        voice: 'custom_voice_123',
      },
      'fal-ai/minimax/speech-2.8-turbo',
    );
    expect(turbo.format).toBe('mp3');
    expect(turbo.input).toEqual({
      audio_setting: { channel: 1, format: 'mp3', sample_rate: 32_000 },
      output_format: 'url',
      prompt: '你好世界',
      voice_setting: {
        emotion: 'happy',
        pitch: 2,
        speed: 1.1,
        voice_id: 'custom_voice_123',
        vol: 1.2,
      },
    });

    const legacy = buildFalMiniMaxSpeechInput(
      { input: 'hello', model: 'speech-02-turbo', voice: 'Wise_Woman' },
      'fal-ai/minimax/speech-02-turbo',
    );
    expect(legacy.input).toMatchObject({
      output_format: 'url',
      text: 'hello',
      voice_setting: { voice_id: 'Wise_Woman' },
    });
    expect(legacy.input).not.toHaveProperty('prompt');
  });

  it('rejects unsupported audio formats cleanly', () => {
    expect(() =>
      buildFalMiniMaxSpeechInput(
        { input: 'hi', model: 'speech-2.8-turbo', params: { format: 'wav' }, voice: 'Wise_Woman' },
        'fal-ai/minimax/speech-2.8-turbo',
      ),
    ).toThrow(/does not support the "wav" format/);
  });
});

describe('createFalSpeech', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('synthesizes via fal-ai/minimax/speech-2.8-turbo, downloads audio URL, and reports MiniMax character usage', async () => {
    const { client, subscribe } = createMockFalClient();
    subscribe.mockResolvedValueOnce({
      data: {
        audio: { content_type: 'audio/mpeg', url: 'https://v3b.fal.media/files/out.mp3' },
        duration_ms: 1200,
      },
      requestId: 'req-1',
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(sampleAudio, { headers: { 'content-type': 'audio/mpeg' }, status: 200 }),
      );
    const onUsage = vi.fn();

    const res = await createFalSpeech(
      client,
      { input: '你好ab', model: 'speech-2.8-turbo', voice: 'cloned_voice_1' },
      { onUsage, provider: 'lobehub' },
    );

    expect(subscribe).toHaveBeenCalledWith('fal-ai/minimax/speech-2.8-turbo', {
      abortSignal: undefined,
      input: {
        audio_setting: { channel: 1, format: 'mp3' },
        output_format: 'url',
        prompt: '你好ab',
        voice_setting: { voice_id: 'cloned_voice_1' },
      },
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://v3b.fal.media/files/out.mp3',
      expect.objectContaining({ signal: undefined }),
    );
    expect(new Uint8Array(res.audio)).toEqual(sampleAudio);
    expect(res.format).toBe('mp3');
    // 2 Han chars (2*2) + 2 ASCII chars = 6 MiniMax billed characters
    expect(res.usage).toMatchObject({ inputCharacters: 6 });
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 6 }));
  });

  it('maps 401 errors to InvalidProviderAPIKey', async () => {
    const { client, subscribe } = createMockFalClient();
    subscribe.mockRejectedValueOnce(Object.assign(new Error('Unauthorized'), { status: 401 }));

    await expect(
      createFalSpeech(
        client,
        { input: 'hi', model: 'speech-2.8-turbo', voice: 'Wise_Woman' },
        { provider: 'fal' },
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
      provider: 'fal',
    });
  });
});

describe('cloneFalVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uploads audio to fal storage and clones with text=null when no preview text is provided', async () => {
    const { client, subscribe, upload } = createMockFalClient();
    upload.mockResolvedValueOnce('https://v3.fal.media/files/ref.mp3');
    subscribe.mockResolvedValueOnce({
      data: {
        audio: null,
        custom_voice_id: 'fal_custom_voice_001',
      },
      requestId: 'req-clone-1',
    });
    const onUsage = vi.fn();

    const res = await cloneFalVoice(
      client,
      {
        audio: sampleAudio,
        fileName: 'ref.mp3',
        mimeType: 'audio/mpeg',
        model: 'speech-2.8-turbo',
        name: 'Hero Voice',
      },
      { onUsage, provider: 'lobehub' },
    );

    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][1]).toEqual({ lifecycle: { expiresIn: '1h' } });
    expect(subscribe).toHaveBeenCalledWith(FAL_MINIMAX_VOICE_CLONE_ENDPOINT, {
      abortSignal: undefined,
      input: {
        audio_url: 'https://v3.fal.media/files/ref.mp3',
        text: null,
      },
    });
    expect(res).toEqual({
      model: 'speech-2.8-turbo',
      name: 'Hero Voice',
      voiceId: 'fal_custom_voice_001',
    });
    expect(onUsage).not.toHaveBeenCalled();
  });

  it('forwards preview text with mapped preview model and reports preview usage', async () => {
    const { client, subscribe, upload } = createMockFalClient();
    upload.mockResolvedValueOnce('https://v3.fal.media/files/ref.wav');
    subscribe.mockResolvedValueOnce({
      data: {
        audio: { url: 'https://v3b.fal.media/files/demo.mp3' },
        custom_voice_id: 'fal_custom_voice_002',
      },
      requestId: 'req-clone-2',
    });
    const onUsage = vi.fn();

    const res = await cloneFalVoice(
      client,
      {
        audio: sampleAudio,
        fileName: 'ref.wav',
        mimeType: 'audio/wav',
        model: 'speech-2.8-turbo',
        name: 'Preview Hero',
        text: '你好',
      },
      { onUsage, provider: 'lobehub' },
    );

    expect(subscribe).toHaveBeenCalledWith(FAL_MINIMAX_VOICE_CLONE_ENDPOINT, {
      abortSignal: undefined,
      input: {
        audio_url: 'https://v3.fal.media/files/ref.wav',
        model: 'speech-02-turbo',
        text: '你好',
      },
    });
    expect(res).toMatchObject({
      demoAudio: 'https://v3b.fal.media/files/demo.mp3',
      model: 'speech-2.8-turbo',
      name: 'Preview Hero',
      usage: expect.objectContaining({ inputCharacters: 4 }),
      voiceId: 'fal_custom_voice_002',
    });
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ inputCharacters: 4 }));
  });

  it('rejects non-MiniMax models with CapabilityNotSupported', async () => {
    const { client, upload } = createMockFalClient();

    await expect(
      cloneFalVoice(
        client,
        {
          audio: sampleAudio,
          model: 'eleven_v4',
          name: 'Wrong Engine',
        },
        { provider: 'lobehub' },
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.CapabilityNotSupported,
      provider: 'lobehub',
    });
    expect(upload).not.toHaveBeenCalled();
  });
});
