import { createHash, timingSafeEqual } from 'node:crypto';

import { type ConnectRouter, createConnectRouter } from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';

export type { ServiceImpl } from '@connectrpc/connect';

export interface GoHostOptions {
  /** The path the services are mounted under, without a slash at the end. */
  basePath: string;
  routes: (router: ConnectRouter) => void;
  /** The credential a Go service must present. */
  token: string;
}

const MAX_REQUEST_BYTES = 1 << 20;

const digest = (value: string) => createHash('sha256').update(value).digest();

/** Answers calls that LobeHub's Go services make to this server, as a fetch handler. */
export const createGoHost = ({ basePath, routes, token }: GoHostOptions) => {
  const router = createConnectRouter({
    connect: true,
    grpc: false,
    grpcWeb: false,
    readMaxBytes: MAX_REQUEST_BYTES,
  });
  routes(router);
  const handlers = new Map(
    router.handlers.map((handler) => [
      basePath + handler.requestPath,
      createFetchHandler(handler, { httpVersion: '1.1' }),
    ]),
  );
  const expected = digest(`Bearer ${token}`);

  return async (request: Request): Promise<Response> => {
    // Before anything of the request is read or answered.
    if (!timingSafeEqual(digest(request.headers.get('authorization') ?? ''), expected))
      return Response.json({ code: 'unauthenticated', message: 'unknown caller' }, { status: 401 });

    const handler = handlers.get(new URL(request.url).pathname);
    return handler ? handler(request) : new Response(null, { status: 404 });
  };
};
