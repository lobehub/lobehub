// @vitest-environment node
import { S3Client } from '@aws-sdk/client-s3';
import { LARGE_ALLOCATION_WARN_BYTES } from '@lobechat/const/largeAllocation';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileS3, FileTooLargeError } from './index';

vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/s3-request-presigner');

vi.mock('@/envs/file', () => ({
  fileEnv: {
    S3_ACCESS_KEY_ID: 'test-access-key',
    S3_BUCKET: 'test-bucket',
    S3_ENABLE_PATH_STYLE: false,
    S3_ENDPOINT: 'https://s3.amazonaws.com',
    S3_REGION: 'us-east-1',
    S3_SECRET_ACCESS_KEY: 'test-secret-key',
  },
}));

const MiB = 1024 * 1024;

/** The JSON object of the one large-allocation line written to console.warn. */
const loggedLines = (warn: { mock: { calls: unknown[][] } }) =>
  warn.mock.calls.map((args) => JSON.parse(args[0] as string));

describe('FileS3 whole-object reads: size cap and large-allocation log', () => {
  let send: ReturnType<typeof vi.fn>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    send = vi.fn();
    (S3Client as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
      return { config: { requestHandler: {} }, middlewareStack: { add: vi.fn() }, send };
    });
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  const objectOf = (contentLength: number) => {
    const body = {
      destroy: vi.fn(),
      transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
      transformToString: vi.fn().mockResolvedValue('{}'),
    };
    send.mockResolvedValue({ Body: body, ContentLength: contentLength });
    return body;
  };

  it('refuses an object over maxBytes before reading its body', async () => {
    const body = objectOf(10 * MiB + 1);

    const error = await new FileS3()
      .getFileByteArray('files/u/a.mp3', { maxBytes: 10 * MiB, op: 'asr.transcribe' })
      .catch((e) => e);

    expect(error).toBeInstanceOf(FileTooLargeError);
    expect(error).toMatchObject({ bytes: 10 * MiB + 1, maxBytes: 10 * MiB });
    expect(body.transformToByteArray).not.toHaveBeenCalled();
    expect(body.destroy).toHaveBeenCalledOnce();

    const [line] = loggedLines(warn);
    expect(line).toMatchObject({
      bytes: 10 * MiB + 1,
      event: 'memory.large_allocation',
      limitBytes: 10 * MiB,
      op: 'asr.transcribe',
      rejected: true,
    });
  });

  it('reads an object at exactly maxBytes', async () => {
    const body = objectOf(10 * MiB);

    await expect(
      new FileS3().getFileByteArray('files/u/a.mp3', { maxBytes: 10 * MiB }),
    ).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(body.transformToByteArray).toHaveBeenCalledOnce();
    // Under the 64 MiB threshold: nothing logged
    expect(warn).not.toHaveBeenCalled();
  });

  it('logs a large read without a cap, with op, size and memory but not the key', async () => {
    objectOf(LARGE_ALLOCATION_WARN_BYTES);

    await new FileS3().getFileByteArray('files/user-secret/name.bin');

    expect(warn).toHaveBeenCalledOnce();
    const [raw] = warn.mock.calls[0];
    expect(raw).not.toContain('user-secret');
    const [line] = loggedLines(warn);
    expect(line).toMatchObject({
      bytes: LARGE_ALLOCATION_WARN_BYTES,
      event: 'memory.large_allocation',
      op: 's3.getFileByteArray',
      rejected: false,
    });
    expect(line.heapUsedBytes).toEqual(expect.any(Number));
    expect(line.rssBytes).toEqual(expect.any(Number));
    expect(line.callers).toEqual(expect.any(Array));
  });

  it('applies the same cap to getFileContent', async () => {
    const body = objectOf(2 * MiB);

    await expect(
      new FileS3().getFileContent('dataset.jsonl', undefined, {
        maxBytes: MiB,
        op: 'ragEval.importDatasetRecords',
      }),
    ).rejects.toBeInstanceOf(FileTooLargeError);
    expect(body.transformToString).not.toHaveBeenCalled();
    expect(loggedLines(warn)[0]).toMatchObject({
      op: 'ragEval.importDatasetRecords',
      rejected: true,
    });
  });

  it('logs getFileContent under its own op', async () => {
    objectOf(LARGE_ALLOCATION_WARN_BYTES + 1);

    await new FileS3().getFileContent('big.json');

    expect(loggedLines(warn)[0]).toMatchObject({ op: 's3.getFileContent', rejected: false });
  });

  it('reads normally when the response has no ContentLength', async () => {
    send.mockResolvedValue({
      Body: { transformToByteArray: vi.fn().mockResolvedValue(new Uint8Array([9])) },
    });

    await expect(new FileS3().getFileByteArray('k', { maxBytes: 1 })).resolves.toEqual(
      new Uint8Array([9]),
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
