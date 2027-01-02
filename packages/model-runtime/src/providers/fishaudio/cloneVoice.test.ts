// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FISH_AUDIO_DEFAULT_CLONE_MODEL } from './cloneVoice';
import { LobeFishAudioAI } from './index';

const sampleAudio = new Uint8Array([0x52, 0x49, 0x46, 0x46]);

describe('Fish Audio cloneVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts multipart/form-data to /model and returns the created voice model id', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          _id: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
          title: 'Anime Girl',
        }),
        { status: 200 },
      ),
    );

    const runtime = new LobeFishAudioAI({
      apiKey: 'fish-key',
      baseURL: 'https://api.fish.audio/v1',
    });
    const res = await runtime.cloneVoice({
      audio: sampleAudio,
      description: 'Soft voice',
      fileName: 'clip.wav',
      mimeType: 'audio/wav',
      name: 'Anime Girl',
      text: 'Hello there',
    });

    expect(res).toEqual({
      model: FISH_AUDIO_DEFAULT_CLONE_MODEL,
      name: 'Anime Girl',
      voiceId: 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.fish.audio/model');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer fish-key');
    const form = init?.body as FormData;
    expect(form.get('type')).toBe('tts');
    expect(form.get('title')).toBe('Anime Girl');
    expect(form.get('train_mode')).toBe('fast');
    expect(form.get('visibility')).toBe('private');
    expect(form.get('texts')).toBe('Hello there');
    expect(form.get('description')).toBe('Soft voice');
    expect((form.get('voices') as File).name).toBe('clip.wav');
  });

  it('maps HTTP 401 and 402 errors accurately', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'insufficient credit' }), { status: 402 }),
    );

    const runtime = new LobeFishAudioAI({ apiKey: 'fish-key' });
    await expect(runtime.cloneVoice({ audio: sampleAudio, name: 'Test' })).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      provider: 'fishaudio',
    });
  });
});
