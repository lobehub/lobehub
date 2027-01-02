// @vitest-environment node
import { AgentRuntimeErrorType } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isQwenOmniRealtimeCloneModel } from '../../core/usageConverters/tts';
import {
  cloneQwenVoice,
  deleteQwenEnrolledVoice,
  QWEN_VOICE_ENROLLMENT_MODEL,
  resolveDashScopeVoiceCustomizationURL,
  resolveQwenCloneVoiceURL,
  sanitizeDashScopePreferredName,
} from './cloneVoice';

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

describe('resolveDashScopeVoiceCustomizationURL', () => {
  it('rewrites /compatible-mode/v1 to DashScope customization endpoint', () => {
    expect(
      resolveDashScopeVoiceCustomizationURL(
        'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      ),
    ).toBe('https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization');
    expect(
      resolveDashScopeVoiceCustomizationURL('https://dashscope.aliyuncs.com/compatible-mode/v1/'),
    ).toBe('https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization');
  });

  it('handles bare origins, subpath proxies, and empty baseURL', () => {
    expect(resolveDashScopeVoiceCustomizationURL('https://dashscope-intl.aliyuncs.com')).toBe(
      'https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
    expect(
      resolveDashScopeVoiceCustomizationURL('https://proxy.example.com/dash/compatible-mode/v1'),
    ).toBe('https://proxy.example.com/dash/api/v1/services/audio/tts/customization');
    expect(resolveDashScopeVoiceCustomizationURL('')).toBe(
      'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization',
    );
  });
});

describe('sanitizeDashScopePreferredName', () => {
  it('normalizes names to ASCII alphanumeric/underscore within 16 chars', () => {
    expect(sanitizeDashScopePreferredName('Anya Voice #1!')).toBe('anya_voice_1');
    expect(sanitizeDashScopePreferredName('123voice')).toBe('v_123voice');
    expect(sanitizeDashScopePreferredName('小美声音')).toBe('lobevoice');
    expect(sanitizeDashScopePreferredName('abcdefghijklmnopqrstuv')).toBe('abcdefghijklmnop');
  });
});

describe('isQwenOmniRealtimeCloneModel', () => {
  it('matches Qwen Omni Realtime and Qwen3-TTS-VC Realtime models only', () => {
    expect(isQwenOmniRealtimeCloneModel('qwen3.8-omni-flash-realtime')).toBe(true);
    expect(isQwenOmniRealtimeCloneModel('qwen/qwen3.8-omni-flash-realtime')).toBe(true);
    expect(isQwenOmniRealtimeCloneModel('qwen3.5-omni-flash-realtime')).toBe(true);
    expect(isQwenOmniRealtimeCloneModel('qwen3.5-omni-plus-realtime')).toBe(true);
    expect(isQwenOmniRealtimeCloneModel('qwen3-tts-vc-realtime-2026-01-15')).toBe(true);
    expect(isQwenOmniRealtimeCloneModel('qwen3-tts-1.7b')).toBe(false);
    expect(isQwenOmniRealtimeCloneModel('qwen/qwen3-tts-1.7b')).toBe(false);
    expect(isQwenOmniRealtimeCloneModel(undefined)).toBe(false);
  });
});

describe('cloneQwenVoice', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uploads multipart audio with optional flags and reports preview text usage for qwen3-tts', async () => {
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

  it('enrolls custom voices via DashScope qwen-voice-enrollment for Omni Realtime models', async () => {
    const enrolledId = 'qwen-omni-vc-my_agent-voice-20270102-ab12';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          output: { voice: enrolledId },
          request_id: 'req-123',
        }),
        { headers: { 'content-type': 'application/json' }, status: 200 },
      ),
    );

    const res = await cloneQwenVoice(
      {
        audio,
        fileName: 'clip.mp3',
        mimeType: 'audio/mpeg',
        model: 'qwen/qwen3.8-omni-flash-realtime',
        name: 'My Agent!',
      },
      {
        apiKey: 'sk-dashscope',
        baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        provider: 'qwen',
      },
    );

    expect(res).toEqual({
      model: 'qwen/qwen3.8-omni-flash-realtime',
      name: 'My Agent!',
      voiceId: enrolledId,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization');
    expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer sk-dashscope');
    expect((init?.headers as Record<string, string>)?.['Content-Type']).toBe('application/json');

    const body = JSON.parse(init?.body as string);
    expect(body).toEqual({
      input: {
        action: 'create',
        audio: { data: `data:audio/mpeg;base64,${Buffer.from(audio).toString('base64')}` },
        preferred_name: 'my_agent',
        target_model: 'qwen3.8-omni-flash-realtime',
      },
      model: QWEN_VOICE_ENROLLMENT_MODEL,
    });
  });

  it('maps DashScope enrollment errors to AgentRuntimeError', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ code: 'AccessDenied.Unpurchased', message: 'Not activated' }), {
        headers: { 'content-type': 'application/json' },
        status: 403,
      }),
    );

    await expect(
      cloneQwenVoice(
        { audio, model: 'qwen3.8-omni-flash-realtime', name: 'Test' },
        {
          apiKey: 'sk-bad',
          baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          provider: 'qwen',
        },
      ),
    ).rejects.toMatchObject({
      error: expect.objectContaining({ message: expect.stringContaining('Not activated') }),
      errorType: AgentRuntimeErrorType.PermissionDenied,
      provider: 'qwen',
    });
  });

  it('deletes enrolled voices via DashScope qwen-voice-enrollment action=delete', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ request_id: 'req-del' }), {
        headers: { 'content-type': 'application/json' },
        status: 200,
      }),
    );

    await deleteQwenEnrolledVoice({
      apiKey: 'sk-dashscope',
      baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      voiceId: 'qwen-omni-vc-test-1234',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://dashscope-intl.aliyuncs.com/api/v1/services/audio/tts/customization');
    expect(JSON.parse(init?.body as string)).toEqual({
      input: {
        action: 'delete',
        voice: 'qwen-omni-vc-test-1234',
      },
      model: QWEN_VOICE_ENROLLMENT_MODEL,
    });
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
