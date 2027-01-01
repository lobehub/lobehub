import { createHash, timingSafeEqual } from 'node:crypto';

import type { DescService } from '@bufbuild/protobuf';
import {
  type ConnectRouter,
  type ConnectRouterOptions,
  createConnectRouter,
  type ServiceImpl,
} from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';

import { AccessService } from './gen/lobehub/internal/v1/access_pb';

export type { ServiceImpl } from '@connectrpc/connect';

/** What a service may set for itself. */
export type RpcServiceOptions = Pick<
  ConnectRouterOptions,
  'acceptCompression' | 'readMaxBytes' | 'writeMaxBytes'
>;

/** In a table: every service that proves who it is. Only for `GetAccessTable`. */
export const ANY_SERVICE = '*';

/**
 * The services that may call a method, by its full name, such as
 * `lobehub.oidc.v1.HostService/ResolveAccount`, or by an HTTP method with a path, such as
 * `POST /internal/llm/{protocol}`. One that nobody calls has an empty list. A server has one table,
 * in its code, and nothing at run time changes it. `go/pkg/access` is the same in Go.
 */
export type AccessTable = Readonly<Record<string, readonly string[]>>;

export interface RpcService {
  options?: RpcServiceOptions;
  register: (router: ConnectRouter) => void;
  /** Its name with the package, such as `lobehub.oidc.v1.HostService`. */
  typeName: string;
}

/** What is not an RPC, on the same port and in the same table. */
export interface HttpRoute {
  /** Gets what stands for the names in braces. */
  handle: (request: Request, params: Record<string, string>) => Promise<Response>;
  /** As in the table: `POST /internal/llm/{protocol}`. A name in braces is one segment. */
  method: string;
}

export interface RpcCredential {
  /** The caller. It can have two tokens while one replaces the other. */
  name: string;
  token: string;
}

/** How a caller proves who it is. */
export type RpcTransport = 'mtls' | 'token';

/** What became of a request. */
export interface RpcRequest {
  /** Whether it was let through to its method. */
  accepted: boolean;
  /** Missing when nobody knows the caller. */
  caller?: string;
  /** As in the table. Missing when the table does not have it. */
  method?: string;
  transport: RpcTransport;
}

export interface RpcServices {
  /** Hears of every request, before its method runs. For measuring; it must not throw. */
  onRequest?: (request: RpcRequest) => void;
  routes?: readonly HttpRoute[];
  services: readonly RpcService[];
  /** Has every method of the services, every route, and nothing else. */
  table: AccessTable;
}

export interface RpcHandlerOptions extends RpcServices {
  credentials: readonly RpcCredential[];
}

const MAX_REQUEST_BYTES = 1 << 20;

const digest = (value: string) => createHash('sha256').update(value).digest();

const refuse = (status: number, code: string, message: string) =>
  Response.json({ code, message }, { status });

export const rpcService = <T extends DescService>(
  service: T,
  { implementation, options }: { implementation: ServiceImpl<T>; options?: RpcServiceOptions },
): RpcService => ({
  options,
  register: (router) => router.service(service, implementation),
  typeName: service.typeName,
});

const GET_ACCESS_TABLE = `${AccessService.typeName}/${AccessService.method.getAccessTable.name}`;

/** Tells every service the table of this server. The table needs a line for it. */
export const accessService = (
  table: AccessTable,
  /** The environment is that of the certificate, if there is one. */
  describe: () => { environment?: string; service: string; version: string },
): RpcService => {
  const rules = Object.entries(table)
    .map(([method, callers]) => ({
      anyService: callers.includes(ANY_SERVICE),
      callers: callers.filter((it) => it !== ANY_SERVICE),
      method,
    }))
    .sort((a, b) => (a.method < b.method ? -1 : 1));
  return rpcService(AccessService, {
    implementation: { getAccessTable: () => ({ ...describe(), rules }) },
  });
};

type Answer = (request: Request) => Promise<Response>;

/** Finds the route of a request, or nothing for a path that only looks like it. */
const matchRoute = ({ handle, method: line }: HttpRoute) => {
  const [method, template] = line.split(' ');
  const pattern = template.split('/').map((it) => /^\{(\w+)\}$/.exec(it)?.[1] ?? { exact: it });
  return (request: Request, pathname: string): Answer | undefined => {
    const parts = pathname.split('/');
    if (request.method !== method || parts.length !== pattern.length) return;
    const params: Record<string, string> = {};
    for (const [i, it] of pattern.entries())
      if (typeof it === 'string' && parts[i]) params[it] = parts[i];
      else if (typeof it === 'string' || it.exact !== parts[i]) return;
    return () => handle(request, params);
  };
};

const createAnswer = (
  transport: RpcTransport,
  { onRequest, routes = [], services, table }: RpcServices,
) => {
  const matchers = new Map(routes.map((it) => [it.method, matchRoute(it)]));
  const methods = new Map<string, Answer>(
    services.flatMap(({ options, register }) => {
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
            handler.requestPath.slice(1),
            createFetchHandler(handler, { httpVersion: '1.1' }),
          ] as const,
      );
    }),
  );
  // Also when the server starts: a deployment adds methods and lines of its own.
  const wrong = [
    ...[...methods.keys(), ...matchers.keys()].filter((it) => !Object.hasOwn(table, it)),
    ...Object.keys(table).filter((it) => !methods.has(it) && !matchers.has(it)),
  ];
  if (wrong.length > 0)
    throw new Error(`Not both a method and a line of the access table: ${wrong.join(', ')}`);
  for (const [method, callers] of Object.entries(table))
    if (callers.includes(ANY_SERVICE) && method !== GET_ACCESS_TABLE)
      throw new Error(`The access table opens ${method} to any service`);

  /** The line of the table for a request, and what answers it. */
  const find = (request: Request): { answer?: Answer; name: string } => {
    const { pathname } = new URL(request.url);
    for (const [name, match] of matchers) {
      const answer = match(request, pathname);
      if (answer) return { answer, name };
    }
    const name = pathname.slice(1);
    return { answer: methods.get(name), name };
  };

  return async (request: Request, caller: string | undefined): Promise<Response> => {
    // Before anything of the request is read or answered.
    const { answer, name } = find(request);
    const accepted =
      !!answer && !!caller && (table[name].includes(caller) || table[name].includes(ANY_SERVICE));
    onRequest?.({ accepted, caller, method: answer && name, transport });

    if (!caller) return refuse(401, 'unauthenticated', 'unknown caller');
    if (!answer) return new Response(null, { status: 404 });
    if (!accepted) return refuse(403, 'permission_denied', `not for ${caller}`);
    return answer(request);
  };
};

/** Answers the ConnectRPC calls of LobeHub's other services, as a fetch handler. */
export const createRpcHandler = ({ credentials, ...rest }: RpcHandlerOptions) => {
  const answer = createAnswer('token', rest);
  const known = credentials.map(({ name, token }) => ({
    expected: digest(`Bearer ${token}`),
    name,
  }));

  return (request: Request): Promise<Response> => {
    const presented = digest(request.headers.get('authorization') ?? '');
    const caller = known.find(({ expected }) => timingSafeEqual(presented, expected))?.name;
    return answer(request, caller);
  };
};

/**
 * The same on a port where callers show a certificate. The second argument is the caller that
 * `InternalTls.callerOf` has read from the connection. A token in the request means nothing.
 */
export const createCertificateRpcHandler = (services: RpcServices) =>
  createAnswer('mtls', services);
