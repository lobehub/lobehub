import { TRPCError } from '@trpc/server';
import { describe, expect, it } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { createContextInner } from '@/libs/trpc/lambda/context';
import { TrustedClientUnavailableError } from '@/libs/trusted-client/errors';

import { trpc } from '../lambda/init';
import { toUpstreamTRPCError, upstreamError } from './upstreamError';

const sdkError = (props: Record<string, unknown>, metadata: Record<string, unknown> = {}) =>
  Object.assign(new Error(String(props.name ?? 'UnknownError')), props, {
    $metadata: { attempts: 3, totalRetryDelay: 195, ...metadata },
  });

const createRouter = (thrown: unknown) => {
  const appRouter = trpc.router({
    run: trpc.procedure.use(upstreamError).mutation(() => {
      throw thrown;
    }),
  });

  return createCallerFactory(appRouter);
};

const callWith = async (thrown: unknown) => {
  const caller = createRouter(thrown)(await createContextInner());
  return caller.run().catch((error: TRPCError) => error);
};

describe('upstreamError middleware', () => {
  // Not UNAUTHORIZED: that would ask the user to sign in again, which cannot help.
  it('answers "temporarily unavailable" when no trusted client token can be issued', async () => {
    const cause = new TrustedClientUnavailableError(new Error('connect ECONNREFUSED 10.0.0.1'));

    for (const thrown of [
      cause,
      new TRPCError({ cause, code: 'INTERNAL_SERVER_ERROR', message: 'Failed to fork agent' }),
    ]) {
      const error = await callWith(thrown);

      expect(error.code).toBe('SERVICE_UNAVAILABLE');
      expect(error.message).toBe(cause.message);
      expect(error.message).not.toContain('10.0.0.1');
    }
  });

  it('tags an upstream 5xx (R2 HeadObject 500) as UPSTREAM_ERROR', async () => {
    const cause = sdkError({ $fault: 'server', name: 'UnknownError' }, { httpStatusCode: 500 });

    const error = await callWith(cause);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe('UPSTREAM_ERROR: Upstream service error (HTTP 500): UnknownError');
    expect(error.cause).toBe(cause);
  });

  it('tags an upstream 503 as UPSTREAM_ERROR', async () => {
    const error = await callWith(
      sdkError({ $fault: 'server', name: 'ServiceUnavailable' }, { httpStatusCode: 503 }),
    );

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe(
      'UPSTREAM_ERROR: Upstream service error (HTTP 503): ServiceUnavailable',
    );
  });

  it('tags an SDK timeout as UPSTREAM_TIMEOUT', async () => {
    const error = await callWith(sdkError({ code: 'ETIMEDOUT', name: 'TimeoutError' }));

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe('UPSTREAM_TIMEOUT: Upstream service error: TimeoutError');
  });

  it('tags a socket failure as UPSTREAM_ERROR', async () => {
    const error = await callWith(sdkError({ code: 'ECONNRESET', name: 'Error' }));

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe('UPSTREAM_ERROR: Upstream service error: Error');
  });

  it('finds the SDK error deeper in the cause chain', async () => {
    const root = sdkError({ $fault: 'server', name: 'InternalError' }, { httpStatusCode: 500 });
    const wrapped = new Error('reserve failed', { cause: root });

    const error = await callWith(wrapped);

    expect(error.message).toBe('UPSTREAM_ERROR: Upstream service error (HTTP 500): InternalError');
    expect(error.cause).toBe(root);
  });

  it('keeps upstream 4xx as INTERNAL_SERVER_ERROR (misconfiguration is our bug)', async () => {
    const error = await callWith(
      sdkError({ $fault: 'client', name: 'AccessDenied' }, { httpStatusCode: 403 }),
    );

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe('AccessDenied');
  });

  it('keeps SDK errors without a response or network code as INTERNAL_SERVER_ERROR', async () => {
    const error = await callWith(sdkError({ name: 'CredentialsProviderError' }));

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
  });

  it('leaves plain errors untouched', async () => {
    const error = await callWith(new Error('boom'));

    expect(error.code).toBe('INTERNAL_SERVER_ERROR');
    expect(error.message).toBe('boom');
  });

  it('does not override codes routers chose deliberately', async () => {
    const error = await callWith(
      new TRPCError({
        cause: sdkError({ $fault: 'server' }, { httpStatusCode: 500 }),
        code: 'CONFLICT',
      }),
    );

    expect(error.code).toBe('CONFLICT');
  });
});

describe('toUpstreamTRPCError', () => {
  it('returns undefined when there is no cause', () => {
    expect(toUpstreamTRPCError(new TRPCError({ code: 'INTERNAL_SERVER_ERROR' }))).toBeUndefined();
  });
});
