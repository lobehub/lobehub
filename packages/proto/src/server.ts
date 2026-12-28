import { createHash, timingSafeEqual } from 'node:crypto';

import type { DescService } from '@bufbuild/protobuf';
import {
  type ConnectRouter,
  type ConnectRouterOptions,
  createConnectRouter,
  type ServiceImpl,
} from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';

export type { ServiceImpl } from '@connectrpc/connect';

/** What a service may set for itself. */
export type RpcServiceOptions = Pick<
  ConnectRouterOptions,
  'acceptCompression' | 'readMaxBytes' | 'writeMaxBytes'
>;

export interface RpcService {
  /** The names of the credentials that may call it. */
  callers: readonly string[];
  options?: RpcServiceOptions;
  register: (router: ConnectRouter) => void;
  /** Its name with the package, such as `lobehub.oidc.v1.HostService`. */
  typeName: string;
}

export interface RpcCredential {
  /** The caller. It can have two tokens while one replaces the other. */
  name: string;
  token: string;
}

export interface RpcHandlerOptions {
  credentials: readonly RpcCredential[];
  services: readonly RpcService[];
}

const MAX_REQUEST_BYTES = 1 << 20;

const digest = (value: string) => createHash('sha256').update(value).digest();

const refuse = (status: number, code: string, message: string) =>
  Response.json({ code, message }, { status });

export const rpcService = <T extends DescService>(
  service: T,
  {
    callers,
    implementation,
    options,
  }: {
    callers: readonly string[];
    implementation: ServiceImpl<T>;
    options?: RpcServiceOptions;
  },
): RpcService => ({
  callers,
  options,
  register: (router) => router.service(service, implementation),
  typeName: service.typeName,
});

/** Answers the ConnectRPC calls of LobeHub's other services, as a fetch handler. */
export const createRpcHandler = ({ credentials, services }: RpcHandlerOptions) => {
  const handlers = new Map(
    services.flatMap(({ callers, options, register }) => {
      const router = createConnectRouter({
        connect: true,
        grpc: false,
        grpcWeb: false,
        readMaxBytes: MAX_REQUEST_BYTES,
        ...options,
      });
      register(router);
      return router.handlers.map(
        (handler) =>
          [
            handler.requestPath,
            { answer: createFetchHandler(handler, { httpVersion: '1.1' }), callers },
          ] as const,
      );
    }),
  );
  const known = credentials.map(({ name, token }) => ({
    expected: digest(`Bearer ${token}`),
    name,
  }));

  return async (request: Request): Promise<Response> => {
    // Before anything of the request is read or answered.
    const presented = digest(request.headers.get('authorization') ?? '');
    const caller = known.find(({ expected }) => timingSafeEqual(presented, expected))?.name;
    if (!caller) return refuse(401, 'unauthenticated', 'unknown caller');

    const handler = handlers.get(new URL(request.url).pathname);
    if (!handler) return new Response(null, { status: 404 });
    if (!handler.callers.includes(caller))
      return refuse(403, 'permission_denied', `not for ${caller}`);
    return handler.answer(request);
  };
};
