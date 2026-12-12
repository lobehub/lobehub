// @vitest-environment node
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

import type { S3Client } from '@aws-sdk/client-s3';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { S3 } from './index';

vi.mock('@/envs/file', () => ({
  fileEnv: { S3_PREVIEW_URL_EXPIRE_IN: 7200 },
}));

interface CapturedRequest {
  body?: unknown;
  headers: Record<string, string>;
  method: string;
  query?: Record<string, unknown>;
}

const DELETE_RESULT_XML =
  '<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"></DeleteResult>';

/**
 * A real SDK client whose transport records each signed request instead of
 * sending it, so the assertions see the exact headers the storage would get.
 */
const createRecordingS3 = () => {
  const requests: CapturedRequest[] = [];
  const s3 = new S3('test-access-key', 'test-secret-key', 'https://cos.ap-chengdu.myqcloud.com', {
    bucket: 'lobe-1300000000',
    region: 'ap-chengdu',
  });
  const client = (s3 as unknown as { client: S3Client }).client;

  Object.assign(client.config, {
    requestHandler: {
      handle: async (request: CapturedRequest) => {
        requests.push(request);
        const isBatchDelete = request.query && 'delete' in request.query;

        return {
          response: {
            body: Readable.from([Buffer.from(isBatchDelete ? DELETE_RESULT_XML : '')]),
            headers: {},
            statusCode: request.method === 'DELETE' ? 204 : 200,
          },
        };
      },
    },
  });

  return { requests, s3 };
};

const headerNames = (request: CapturedRequest) =>
  Object.keys(request.headers).map((name) => name.toLowerCase());

describe('Content-MD5 for DeleteObjects', () => {
  let recording: ReturnType<typeof createRecordingS3>;

  beforeEach(() => {
    recording = createRecordingS3();
  });

  it('sends the MD5 of the batch body that Tencent Cloud COS requires', async () => {
    await recording.s3.deleteFiles(['files/494311/a.png', 'files/494311/b.png']);

    expect(recording.requests).toHaveLength(1);
    const [request] = recording.requests;
    expect(request.method).toBe('POST');
    expect(typeof request.body).toBe('string');

    const expectedMd5 = createHash('md5')
      .update(request.body as string)
      .digest('base64');
    expect(request.headers['content-md5']).toBe(expectedMd5);
  });

  it('replaces the CRC32 checksum headers instead of sending both', async () => {
    await recording.s3.deleteFiles(['files/494311/a.png']);

    const names = headerNames(recording.requests[0]);
    expect(names.filter((name) => name.startsWith('x-amz-checksum-'))).toEqual([]);
    expect(names).not.toContain('x-amz-sdk-checksum-algorithm');
  });

  it('signs the Content-MD5 header with the request', async () => {
    await recording.s3.deleteFiles(['files/494311/a.png']);

    const authorization = recording.requests[0].headers.authorization;
    const signedHeaders = /SignedHeaders=([^,]+)/.exec(authorization)?.[1].split(';');
    expect(signedHeaders).toContain('content-md5');
  });

  it('leaves other commands untouched', async () => {
    await recording.s3.deleteFile('files/494311/a.png');

    expect(recording.requests).toHaveLength(1);
    expect(recording.requests[0].method).toBe('DELETE');
    expect(headerNames(recording.requests[0])).not.toContain('content-md5');
  });
});
