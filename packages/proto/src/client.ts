import type { DescService } from '@bufbuild/protobuf';
import { type Client, createClient, type Interceptor } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-node';

import type { InternalTls } from './tls';

export type { DescService } from '@bufbuild/protobuf';
export { type Client, Code, ConnectError, type Interceptor } from '@connectrpc/connect';

export interface GoClientOptions {
  /** Where the Go service listens for internal requests. */
  baseUrl: string;
  /** Run around every call, the first one outermost. */
  interceptors?: Interceptor[];
  /** Hears how each call went, by its method. For measuring; it must not throw. */
  onCall?: (method: string, ms: number, error?: unknown) => void;
  /** How long a call may take before it fails with `deadline_exceeded`. */
  timeoutMs?: number;
  /**
   * The certificate of this server. It is shown, and no token sent, when the address begins with
   * `https://`. A service that refuses it is not asked again with the token.
   */
  tls?: InternalTls;
  /** The credential the Go service knows this caller by, where no certificate is shown. */
  token?: string;
}

const DEFAULT_TIMEOUT_MS = 5000;

/** A client for one of LobeHub's Go services. Works in Node.js only. */
export const createGoClient = <T extends DescService>(
  service: T,
  {
    baseUrl,
    interceptors = [],
    onCall,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    tls,
    token,
  }: GoClientOptions,
): Client<T> => {
  const certificate = new URL(baseUrl).protocol === 'https:' ? tls : undefined;
  // `Headers` would name the whole credential in its error.
  if (!certificate && !/^[!-~]+$/.test(token ?? ''))
    throw new Error('The token for a Go service may only contain visible ASCII characters');

  const authorize: Interceptor = (next) => (request) => {
    if (!certificate) request.header.set('Authorization', `Bearer ${token}`);
    return next(request);
  };

  const observe: Interceptor = (next) => async (request) => {
    const startedAt = performance.now();
    const report = (error?: unknown) =>
      onCall?.(request.method.name, performance.now() - startedAt, error);
    try {
      const response = await next(request);
      report();
      return response;
    } catch (error) {
      report(error);
      throw error;
    }
  };

  return createClient(
    service,
    createConnectTransport({
      baseUrl,
      defaultTimeoutMs: timeoutMs,
      httpVersion: '1.1',
      interceptors: [...(onCall ? [observe] : []), ...interceptors, authorize],
      // Read for each request, so that a new certificate is used at once.
      nodeOptions: certificate && {
        get agent() {
          return certificate.agent;
        },
      },
    }),
  );
};
