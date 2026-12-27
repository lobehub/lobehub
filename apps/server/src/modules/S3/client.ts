import { S3Client } from '@aws-sdk/client-s3';

import { addContentMd5ToDeleteObjects } from './contentMd5';

export interface S3ClientConfig {
  accessKeyId: string;
  endpoint: string;
  forcePathStyle?: boolean;
  region: string;
  secretAccessKey: string;
}

const AGENT_OPTIONS = {
  keepAlive: true,
  // Per storage host. The SDK's default of 50 assumes a pool per client.
  maxSockets: 256,
  // Closes idle connections. Requests in progress are unaffected.
  timeout: 60_000,
};

const REQUEST_HANDLER_OPTIONS = {
  httpAgent: AGENT_OPTIONS,
  httpsAgent: AGENT_OPTIONS,
  // Drops a request that has moved no data for this long. Without it, stalled
  // requests keep their place in the pool and can block every other caller.
  // Do not add `connectionTimeout`: it also counts time spent waiting for a
  // free connection, so it fails healthy requests when the pool is busy.
  socketTimeout: 120_000,
};

let sharedRequestHandler: S3Client['config']['requestHandler'] | undefined;

/**
 * A new client on the connection pool shared by the whole process.
 *
 * `S3` is constructed per request, sometimes per file, and a client with its
 * own pool opens a new connection for every object. Only the pool is shared:
 * the SDK counts retries per client, so with one client for everyone a burst
 * of failures would use up the retries of unrelated callers.
 *
 * Never call `destroy()` on the result; it closes the pool for everyone.
 */
export const createS3Client = ({
  accessKeyId,
  endpoint,
  forcePathStyle,
  region,
  secretAccessKey,
}: S3ClientConfig): S3Client => {
  const client = new S3Client({
    credentials: { accessKeyId, secretAccessKey },
    endpoint,
    forcePathStyle,
    region,
    // refs: https://github.com/lobehub/lobe-chat/pull/5479
    requestChecksumCalculation: 'WHEN_REQUIRED',
    requestHandler: sharedRequestHandler ?? REQUEST_HANDLER_OPTIONS,
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  sharedRequestHandler ??= client.config.requestHandler;
  addContentMd5ToDeleteObjects(client);
  return client;
};
