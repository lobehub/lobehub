import { createHash } from 'node:crypto';

import type { S3Client } from '@aws-sdk/client-s3';

const CHECKSUM_HEADER_PREFIX = 'x-amz-checksum-';
const SDK_CHECKSUM_ALGORITHM_HEADER = 'x-amz-sdk-checksum-algorithm';

interface SerializedRequest {
  body?: unknown;
  headers: Record<string, string>;
}

const isFlexibleChecksumHeader = (name: string) => {
  const lower = name.toLowerCase();
  return lower.startsWith(CHECKSUM_HEADER_PREFIX) || lower === SDK_CHECKSUM_ALGORITHM_HEADER;
};

/**
 * Sends DeleteObjects with `Content-MD5` instead of the CRC32 checksum the SDK
 * has computed for it since 3.729.
 *
 * Amazon S3 accepts either header, but Tencent Cloud COS and other
 * S3-compatible stores still require `Content-MD5` and reject the batch with
 * `InvalidRequest: Missing required header for this request: Content-MD5`. The
 * file rows are already deleted by then, so every rejected batch leaves its
 * objects behind in the bucket. The CRC32 headers are dropped together, which
 * is exactly what the SDK sent before 3.729.
 */
export const addContentMd5ToDeleteObjects = (client: S3Client) => {
  client.middlewareStack.add(
    (next, context) => async (args) => {
      if (context.commandName !== 'DeleteObjectsCommand') return next(args);

      const request = args.request as SerializedRequest;
      const { body } = request;
      if (typeof body !== 'string' && !(body instanceof Uint8Array)) return next(args);

      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(request.headers)) {
        if (!isFlexibleChecksumHeader(name) && name.toLowerCase() !== 'content-md5') {
          headers[name] = value;
        }
      }
      headers['content-md5'] = createHash('md5').update(body).digest('base64');

      return next({ ...args, request: { ...request, headers } });
    },
    {
      name: 'contentMd5ForDeleteObjectsMiddleware',
      // Low priority runs it after the SDK's flexible checksum middleware in
      // the same step, so the CRC32 headers exist to be replaced, and still
      // before signing, so the MD5 header is signed with the request.
      priority: 'low',
      step: 'build',
    },
  );
};
