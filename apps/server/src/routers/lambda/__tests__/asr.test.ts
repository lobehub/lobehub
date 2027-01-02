// @vitest-environment node
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { initModelRuntimeFromDB } from '@/server/modules/ModelRuntime';
import { FileTooLargeError } from '@/server/modules/S3';

import { asrRouter, MAX_FILE_AUDIO_BYTES } from '../asr';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

const transcribeMock = vi.fn();
vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromDB: vi.fn(async () => ({ transcribe: transcribeMock })),
}));

const findByIdMock = vi.fn();
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { findById: findByIdMock };
  }),
}));

const getFileByteArrayMock = vi.fn();
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { getFileByteArray: getFileByteArrayMock };
  }),
}));

const caller = asrRouter.createCaller({ jwtPayload: { userId: 'u1' }, userId: 'u1' } as any);

beforeEach(() => {
  transcribeMock.mockResolvedValue({ text: 'hello world' });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('asrRouter.transcribe', () => {
  it('transcribes inline base64 audio', async () => {
    const res = await caller.transcribe({
      audioBase64: Buffer.from('audio-bytes').toString('base64'),
      fileName: 'clip.mp3',
      model: 'whisper-1',
      provider: 'openai',
    });

    expect(res).toEqual({ text: 'hello world' });
    expect(findByIdMock).not.toHaveBeenCalled();

    const payload = transcribeMock.mock.calls[0][0];
    expect(payload.file).toBeInstanceOf(File);
    expect(payload.fileName).toBe('clip.mp3');
    expect(await payload.file.text()).toBe('audio-bytes');
  });

  it('tags the request with the ASR trigger for route attempts and hooks', async () => {
    await caller.transcribe({
      audioBase64: Buffer.from('audio-bytes').toString('base64'),
      model: 'gemini-3.5-transcribe',
      provider: 'lobehub',
    });

    expect(transcribeMock.mock.calls[0][1]).toEqual({
      metadata: { trigger: 'asr' },
      user: 'u1',
    });
  });

  it('resolves a fileId by downloading the bytes from storage', async () => {
    findByIdMock.mockResolvedValue({
      fileType: 'audio/mp4',
      name: 'meeting.m4a',
      url: 's3-key/meeting.m4a',
    });
    getFileByteArrayMock.mockResolvedValue(new Uint8Array(Buffer.from('from-s3')));

    const res = await caller.transcribe({ fileId: 'file_123', model: 'whisper-1' });

    expect(res).toEqual({ text: 'hello world' });
    expect(findByIdMock).toHaveBeenCalledWith('file_123');
    expect(getFileByteArrayMock).toHaveBeenCalledWith('s3-key/meeting.m4a', {
      maxBytes: MAX_FILE_AUDIO_BYTES,
      op: 'asr.transcribe',
    });

    const payload = transcribeMock.mock.calls[0][0];
    expect(payload.fileName).toBe('meeting.m4a');
    expect(payload.file.type).toBe('audio/mp4');
    expect(await payload.file.text()).toBe('from-s3');
  });

  it('rejects when neither fileId nor audioBase64 is provided', async () => {
    await expect(caller.transcribe({ model: 'whisper-1' } as any)).rejects.toThrow();
  });

  it('rejects oversized inline base64 and guides to fileId', async () => {
    // > 3MB decoded → base64 string exceeds the cap
    const tooBig = 'A'.repeat(5 * 1024 * 1024);

    await expect(caller.transcribe({ audioBase64: tooBig, model: 'whisper-1' })).rejects.toThrow(
      /fileId/i,
    );
    expect(transcribeMock).not.toHaveBeenCalled();
  });

  it('rejects when both fileId and audioBase64 are provided', async () => {
    await expect(
      caller.transcribe({
        audioBase64: Buffer.from('x').toString('base64'),
        fileId: 'file_123',
        model: 'whisper-1',
      } as any),
    ).rejects.toThrow();
  });

  it('throws NOT_FOUND when the fileId does not exist', async () => {
    findByIdMock.mockResolvedValue(undefined);

    await expect(caller.transcribe({ fileId: 'missing', model: 'whisper-1' })).rejects.toThrow(
      /not found/i,
    );
    expect(getFileByteArrayMock).not.toHaveBeenCalled();
  });

  it('throws NOT_FOUND when the stored object is gone (NoSuchKey)', async () => {
    findByIdMock.mockResolvedValue({
      fileType: 'audio/mp4',
      name: 'gone.m4a',
      url: 's3-key/gone.m4a',
    });
    getFileByteArrayMock.mockRejectedValue({ Code: 'NoSuchKey' });

    await expect(caller.transcribe({ fileId: 'file_x', model: 'whisper-1' })).rejects.toThrow(
      /no longer available/i,
    );
  });

  describe('a failed model call', () => {
    const transcribe = () =>
      caller.transcribe({
        audioBase64: Buffer.from('x').toString('base64'),
        model: 'whisper-1',
      });

    it.each([
      [
        'an exhausted budget',
        { errorType: 'InsufficientBudgetForModel' },
        'InsufficientBudgetForModel',
      ],
      ['a retired model', { errorType: 'LobeHubModelDeprecated' }, 'LobeHubModelDeprecated'],
      [
        'a request the provider rejects',
        Object.assign(new Error('Invalid file format'), { status: 400 }),
        'Invalid file format',
      ],
    ])('answers %s with a 4xx and its reason', async (_, failure, message) => {
      transcribeMock.mockRejectedValue(failure);

      const error = await transcribe().catch((e) => e);

      expect(error.message).toBe(message);
      expect(getHTTPStatusCodeFromError(error)).toBeGreaterThanOrEqual(400);
      expect(getHTTPStatusCodeFromError(error)).toBeLessThan(500);
    });

    it('answers a missing provider key without a 401, which would sign the user out', async () => {
      vi.mocked(initModelRuntimeFromDB).mockRejectedValueOnce({
        errorType: 'InvalidProviderAPIKey',
      });

      await expect(transcribe()).rejects.toMatchObject({
        code: 'PRECONDITION_FAILED',
        message: 'InvalidProviderAPIKey',
      });
    });

    it('keeps an upstream fault a 500 that names its type', async () => {
      transcribeMock.mockRejectedValue({
        error: { message: 'upstream down' },
        errorType: 'ProviderBizError',
      });

      // The public API reads the payload from `cause`.
      await expect(transcribe()).rejects.toMatchObject({
        cause: { error: { message: 'upstream down' }, errorType: 'ProviderBizError' },
        code: 'INTERNAL_SERVER_ERROR',
        message: 'ProviderBizError',
      });
    });

    it('leaves an unknown error as it is', async () => {
      transcribeMock.mockRejectedValue(new Error('boom'));

      await expect(transcribe()).rejects.toMatchObject({
        code: 'INTERNAL_SERVER_ERROR',
        message: 'boom',
      });
    });
  });

  it('answers PAYLOAD_TOO_LARGE when the stored file is over the cap', async () => {
    findByIdMock.mockResolvedValue({
      fileType: 'audio/wav',
      name: 'long.wav',
      url: 's3-key/long.wav',
    });
    getFileByteArrayMock.mockRejectedValue(
      new FileTooLargeError(MAX_FILE_AUDIO_BYTES + 1, MAX_FILE_AUDIO_BYTES),
    );

    await expect(
      caller.transcribe({ fileId: 'file_big', model: 'whisper-1' }),
    ).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(transcribeMock).not.toHaveBeenCalled();
  });
});
