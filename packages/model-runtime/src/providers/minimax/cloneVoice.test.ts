// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  cloneMiniMaxVoice,
  generateMiniMaxVoiceId,
  isValidMiniMaxVoiceId,
  MINIMAX_DEFAULT_CLONE_MODEL,
} from './cloneVoice';
import { LobeMinimaxAI } from './index';

const sampleAudio = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00]);

describe('MiniMax cloneVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('validates MiniMax voice_id rules and generates valid ids', () => {
    const generated = generateMiniMaxVoiceId();
    expect(isValidMiniMaxVoiceId(generated)).toBe(true);
    expect(isValidMiniMaxVoiceId('MyVoice01')).toBe(true);
    expect(isValidMiniMaxVoiceId('short1')).toBe(false);
    expect(isValidMiniMaxVoiceId('12345678')).toBe(false);
    expect(isValidMiniMaxVoiceId('OnlyLetters')).toBe(false);
    expect(isValidMiniMaxVoiceId('MyVoice01_')).toBe(false);
  });

  it('uploads voice_clone audio then calls /voice_clone and returns the cloned voice', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            base_resp: { status_code: 0, status_msg: 'success' },
            file: { file_id: 987654321 },
            trace_id: 'tr-up',
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            base_resp: { status_code: 0, status_msg: 'success' },
            demo_audio: 'https://cdn.example.com/demo.mp3',
            trace_id: 'tr-clone',
          }),
          { status: 200 },
        ),
      );

    const res = await cloneMiniMaxVoice(
      {
        audio: sampleAudio,
        fileName: 'hero.mp3',
        mimeType: 'audio/mpeg',
        name: 'Hero Voice',
        normalizeVolume: true,
        removeBackgroundNoise: true,
        text: '你好世界',
        voiceId: 'HeroVoice01',
      },
      {
        apiKey: 'mm-key',
        baseURL: 'https://api.minimaxi.com/v1/',
        provider: 'minimax',
      },
    );

    expect(res).toEqual({
      demoAudio: 'https://cdn.example.com/demo.mp3',
      model: MINIMAX_DEFAULT_CLONE_MODEL,
      name: 'Hero Voice',
      usage: {
        cost: 0.000_48,
        inputCharacters: 8,
      },
      voiceId: 'HeroVoice01',
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0];
    expect(uploadUrl).toBe('https://api.minimaxi.com/v1/files/upload');
    expect((uploadInit?.headers as Record<string, string>).Authorization).toBe('Bearer mm-key');
    const uploadForm = uploadInit?.body as FormData;
    expect(uploadForm.get('purpose')).toBe('voice_clone');
    expect((uploadForm.get('file') as File).name).toBe('hero.mp3');

    const [cloneUrl, cloneInit] = fetchMock.mock.calls[1];
    expect(cloneUrl).toBe('https://api.minimaxi.com/v1/voice_clone');
    expect(JSON.parse(String(cloneInit?.body))).toEqual({
      file_id: 987654321,
      model: MINIMAX_DEFAULT_CLONE_MODEL,
      need_noise_reduction: true,
      need_volume_normalization: true,
      text: '你好世界',
      voice_id: 'HeroVoice01',
    });
  });

  it('routes LobeMinimaxAI.cloneVoice to the speech runtime even without a model', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            base_resp: { status_code: 0 },
            file: { file_id: 42 },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ base_resp: { status_code: 0 } }), { status: 200 }),
      );

    const runtime = new LobeMinimaxAI({ apiKey: 'mm-key', sdkType: 'anthropic' });
    const res = await runtime.cloneVoice({
      audio: sampleAudio,
      name: 'Router Cloned',
    });

    expect(res.name).toBe('Router Cloned');
    expect(isValidMiniMaxVoiceId(res.voiceId)).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.minimaxi.com/v1/files/upload');
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.minimaxi.com/v1/voice_clone');
  });

  it('rejects an invalid voiceId before calling fetch', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    await expect(
      cloneMiniMaxVoice(
        { audio: sampleAudio, name: 'Bad', voiceId: 'bad' },
        { apiKey: 'mm-key', baseURL: 'https://api.minimaxi.com/v1', provider: 'minimax' },
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.ProviderBizError,
      provider: 'minimax',
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps MiniMax base_resp error codes to runtime error types', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          base_resp: { status_code: 2049, status_msg: 'invalid api key' },
        }),
        { status: 200 },
      ),
    );

    await expect(
      cloneMiniMaxVoice(
        { audio: sampleAudio, name: 'Auth Fail' },
        { apiKey: 'bad-key', baseURL: 'https://api.minimax.io/v1', provider: 'minimax' },
      ),
    ).rejects.toMatchObject({
      errorType: AgentRuntimeErrorType.InvalidProviderAPIKey,
      provider: 'minimax',
    });
  });
});
