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

const POOL_OPTIONS = { httpAgent: AGENT_OPTIONS, httpsAgent: AGENT_OPTIONS };

/**
 * Drops a pooled request whose connection has been silent for this long.
 * Without it, stalled requests keep their place in the pool and can block
 * every other caller.
 *
 * Do not add `connectionTimeout`: it also counts time spent waiting for a free
 * connection, so it fails healthy requests when the pool is busy.
 */
const STALLED_REQUEST_TIMEOUT_MS = 120_000;

type RequestHandler = S3Client['config']['requestHandler'];

/** The limit is a parameter so tests do not have to wait for the real one. */
export const createRequestHandler = (
  stalledRequestTimeout = STALLED_REQUEST_TIMEOUT_MS,
): RequestHandler => {
  const build = (socketTimeout?: number): RequestHandler =>
    new S3Client({ requestHandler: { ...POOL_OPTIONS, socketTimeout } }).config.requestHandler;
  const pooled = build(stalledRequestTimeout);
  const uploads = build();

  return {
    destroy: () => {
      pooled.destroy?.();
      uploads.destroy?.();
    },
    // The SDK gives an upload of 2 MiB or more a connection of its own, so it
    // cannot block the pool. It must not have the limit either: over HTTPS,
    // Node reports a slow upload of one large buffer as silent while it is
    // still sending.
    handle: (request, options) =>
      (request.headers.Expect === '100-continue' ? uploads : pooled).handle(request, options),
    metadata: pooled.metadata,
  };
};

let sharedRequestHandler: RequestHandler | undefined;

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
  sharedRequestHandler ??= createRequestHandler();
  const client = new S3Client({
    credentials: { accessKeyId, secretAccessKey },
    endpoint,
    forcePathStyle,
    region,
    // refs: https://github.com/lobehub/lobe-chat/pull/5479
    requestChecksumCalculation: 'WHEN_REQUIRED',
    requestHandler: sharedRequestHandler,
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
  addContentMd5ToDeleteObjects(client);
  return client;
};
