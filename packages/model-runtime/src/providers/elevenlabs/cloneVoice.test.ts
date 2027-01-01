// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ELEVENLABS_DEFAULT_CLONE_MODEL } from './cloneVoice';
import { LobeElevenLabsAI } from './index';

const sampleAudio = new Uint8Array([0x49, 0x44, 0x33, 0x03]);

describe('ElevenLabs cloneVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts multipart/form-data to /v1/voices/add with xi-api-key', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ voice_id: '21m00Tcm4TlvDq8ikWAM' }), { status: 200 }),
      );

    const runtime = new LobeElevenLabsAI({
      apiKey: 'el-key',
      baseURL: 'https://api.elevenlabs.io/v1',
    });
    const res = await runtime.cloneVoice({
      audio: sampleAudio,
      description: 'Warm narrator',
      fileName: 'narrator.mp3',
      mimeType: 'audio/mpeg',
      name: 'Narrator',
      removeBackgroundNoise: true,
    });

    expect(res).toEqual({
      model: ELEVENLABS_DEFAULT_CLONE_MODEL,
      name: 'Narrator',
      voiceId: '21m00Tcm4TlvDq8ikWAM',
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.elevenlabs.io/v1/voices/add');
    expect((init?.headers as Record<string, string>)['xi-api-key']).toBe('el-key');
    const form = init?.body as FormData;
    expect(form.get('name')).toBe('Narrator');
    expect(form.get('description')).toBe('Warm narrator');
    expect(form.get('remove_background_noise')).toBe('true');
    expect((form.get('files') as File).name).toBe('narrator.mp3');
  });

  it('maps detail.status errors such as voice_limit_reached to InsufficientQuota', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          detail: { message: 'Maximum voice limit reached', status: 'voice_limit_reached' },
        }),
        { status: 400 },
      ),
    );

    const runtime = new LobeElevenLabsAI({ apiKey: 'el-key' });
    await expect(
      runtime.cloneVoice({ audio: sampleAudio, name: 'Limit Hit' }),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.InsufficientQuota,
      provider: 'elevenlabs',
    });
  });
});
