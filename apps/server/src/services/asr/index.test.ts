// @vitest-environment node
import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@lobechat/const';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AsrService } from './index';

const transcribeMock = vi.fn();
const initModelRuntimeFromDBMock = vi.fn(async () => ({ transcribe: transcribeMock }));
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: (...args: unknown[]) => initModelRuntimeFromDBMock(...(args as [])),
}));

const findByIdMock = vi.fn();
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { findById: findByIdMock };
  }),
}));

const getUserSettingsMock = vi.fn();
vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(function () {
    return { getUserSettings: getUserSettingsMock };
  }),
}));

const getFileByteArrayMock = vi.fn();
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFileByteArray: getFileByteArrayMock };
  }),
}));

const appEnv = vi.hoisted(() => ({ SYSTEM_AGENT: undefined as string | undefined }));
vi.mock('@/envs/app', () => ({ appEnv }));

const service = new AsrService({} as any, 'u1', 'ws1');

beforeEach(() => {
  transcribeMock.mockResolvedValue({ text: 'hello world' });
  getUserSettingsMock.mockResolvedValue(undefined);
  appEnv.SYSTEM_AGENT = undefined;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('AsrService.resolveModel', () => {
  it('uses the built-in default without a setting or deployment override', async () => {
    await expect(service.resolveModel()).resolves.toEqual({
      model: DEFAULT_SYSTEM_AGENT_CONFIG.asr.model,
      provider: DEFAULT_SYSTEM_AGENT_CONFIG.asr.provider,
    });
  });

  it("prefers the person's setting over the deployment's", async () => {
    appEnv.SYSTEM_AGENT = 'asr=lobehub/whisper-1';
    getUserSettingsMock.mockResolvedValue({
      systemAgent: { asr: { model: 'own-model', provider: 'own-provider' } },
    });

    await expect(service.resolveModel()).resolves.toEqual({
      model: 'own-model',
      provider: 'own-provider',
    });
  });

  it("falls back to the deployment's ASR model", async () => {
    appEnv.SYSTEM_AGENT = 'asr=lobehub/whisper-1';

    await expect(service.resolveModel()).resolves.toEqual({
      model: 'whisper-1',
      provider: 'lobehub',
    });
  });
});

describe('AsrService.readStoredAudio', () => {
  it("reads a stored file's bytes with its name and type", async () => {
    findByIdMock.mockResolvedValue({ fileType: 'audio/mp4', name: 'voice.m4a', url: 's3/voice' });
    getFileByteArrayMock.mockResolvedValue(new Uint8Array([1, 2, 3]));

    await expect(service.readStoredAudio('file-1')).resolves.toEqual({
      bytes: new Uint8Array([1, 2, 3]),
      fileName: 'voice.m4a',
      mimeType: 'audio/mp4',
    });
    expect(getFileByteArrayMock).toHaveBeenCalledWith('s3/voice');
  });

  it('reads a file outside the scope as missing', async () => {
    findByIdMock.mockResolvedValue(undefined);

    await expect(service.readStoredAudio('file-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(getFileByteArrayMock).not.toHaveBeenCalled();
  });

  it('reports a file gone from storage as missing', async () => {
    findByIdMock.mockResolvedValue({ fileType: 'audio/mp4', name: 'voice.m4a', url: 's3/voice' });
    getFileByteArrayMock.mockRejectedValue(Object.assign(new Error('gone'), { Code: 'NoSuchKey' }));

    await expect(service.readStoredAudio('file-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'File "file-1" is no longer available in storage.',
    });
  });
});

describe('AsrService.transcribe', () => {
  it("transcribes with the person's provider in their workspace, tagged as ASR", async () => {
    const result = await service.transcribe(
      { bytes: new Uint8Array([1]), fileName: 'voice.m4a', mimeType: 'audio/mp4' },
      { language: 'zh', model: 'gpt-4o-mini-transcribe', provider: 'openai' },
    );

    expect(result).toEqual({ text: 'hello world' });
    expect(initModelRuntimeFromDBMock).toHaveBeenCalledWith({}, 'u1', 'openai', 'ws1');
    const [payload, options] = transcribeMock.mock.calls[0];
    expect(payload).toMatchObject({
      fileName: 'voice.m4a',
      language: 'zh',
      model: 'gpt-4o-mini-transcribe',
    });
    expect(payload.file.type).toBe('audio/mp4');
    expect(options).toEqual({ metadata: { trigger: 'asr' }, user: 'u1' });
  });

  it('refuses a provider without ASR', async () => {
    transcribeMock.mockResolvedValue(undefined);

    await expect(
      service.transcribe(
        { bytes: new Uint8Array([1]), fileName: 'voice.m4a' },
        { model: 'm', provider: 'nope' },
      ),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });
});
