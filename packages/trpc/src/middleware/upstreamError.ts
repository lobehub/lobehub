import { TRPCError } from '@trpc/server';

import { findTrustedClientUnavailable } from '@/libs/trusted-client/errors';

import { trpc } from '../lambda/init';

/**
 * Business codes carried in the message of an INTERNAL_SERVER_ERROR. Not tRPC's
 * BAD_GATEWAY / GATEWAY_TIMEOUT: those answer 502 / 504, which the edge in front
 * of the app replaces with its own error page, dropping the body (and the code).
 */
type UpstreamErrorCode = 'UPSTREAM_ERROR' | 'UPSTREAM_TIMEOUT';

interface SdkErrorLike {
  $fault?: string;
  $metadata?: { attempts?: number; httpStatusCode?: number };
  code?: string;
  name?: string;
}

// Socket-level failures: the request never got an HTTP response from upstream.
const NETWORK_ERROR_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EPIPE',
]);

const MAX_CAUSE_DEPTH = 5;

/**
 * AWS SDK v3 errors (S3 / R2, ...) all carry `$metadata` once they leave the
 * retry middleware, whether they are service errors or network failures.
 */
const isSdkError = (error: unknown): error is SdkErrorLike =>
  !!error &&
  typeof error === 'object' &&
  '$metadata' in error &&
  !!(error as SdkErrorLike).$metadata &&
  typeof (error as SdkErrorLike).$metadata === 'object';

const classifySdkError = (error: SdkErrorLike): UpstreamErrorCode | undefined => {
  const status = error.$metadata?.httpStatusCode;

  if (typeof status === 'number') return status >= 500 ? 'UPSTREAM_ERROR' : undefined;
  if (error.$fault === 'server') return 'UPSTREAM_ERROR';

  if (error.name === 'TimeoutError' || error.code === 'ETIMEDOUT') return 'UPSTREAM_TIMEOUT';
  if (error.code && NETWORK_ERROR_CODES.has(error.code)) return 'UPSTREAM_ERROR';

  // Anything else without a response (credentials, serialization, ...) is ours.
  return undefined;
};

/**
 * Map an error raised by an upstream dependency to the HTTP semantics it deserves:
 * upstream returned 5xx / connection failed → `UPSTREAM_ERROR`, upstream timed
 * out → `UPSTREAM_TIMEOUT`, both still a 500 with the code leading the message.
 * Returns `undefined` for anything that is not clearly an upstream failure, so
 * our own bugs keep surfacing as 500.
 *
 * A missing trusted client token is not an upstream answer: nothing was sent. It
 * becomes a 503, which the edge passes through.
 */
export const toUpstreamTRPCError = (error: TRPCError): TRPCError | undefined => {
  // Respect codes routers chose deliberately; only reclassify the generic 500.
  if (error.code !== 'INTERNAL_SERVER_ERROR') return;

  const unavailable = findTrustedClientUnavailable(error.cause);
  if (unavailable) {
    return new TRPCError({
      cause: unavailable,
      code: 'SERVICE_UNAVAILABLE',
      message: unavailable.message,
    });
  }

  let current: unknown = error.cause;
  for (let depth = 0; current && depth < MAX_CAUSE_DEPTH; depth++) {
    if (isSdkError(current)) {
      const code = classifySdkError(current);
      if (!code) return;

      const status = current.$metadata?.httpStatusCode;
      const reason = current.name || current.code || 'UnknownError';

      return new TRPCError({
        cause: current as Error,
        code: 'INTERNAL_SERVER_ERROR',
        message: `${code}: Upstream service error${status ? ` (HTTP ${status})` : ''}: ${reason}`,
      });
    }

    current = (current as { cause?: unknown }).cause;
  }
};

/**
 * Reclassify upstream failures that bubbled up as INTERNAL_SERVER_ERROR, so an
 * R2 / S3 outage carries `UPSTREAM_ERROR` / `UPSTREAM_TIMEOUT` instead of being
 * indistinguishable from our own 500s in monitoring and on the client.
 */
export const upstreamError = trpc.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;

  const mapped = toUpstreamTRPCError(result.error);
  if (mapped) throw mapped;

  return result;
});
