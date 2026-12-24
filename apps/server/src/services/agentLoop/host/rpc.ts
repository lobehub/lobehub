import { Code, ConnectError, createConnectRouter, type Interceptor } from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import { compressionGzip } from '@connectrpc/connect-node';

import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { HostService } from '@/server/modules/AgentLoop/proto/host_pb';

import { hostMessageBytes, hostService } from './service';

const sanitize: Interceptor = (next) => async (request) => {
  try {
    return await next(request);
  } catch (error) {
    if (error instanceof ConnectError) throw error;
    throw new ConnectError('Agent service unavailable', Code.Unavailable);
  }
};

/** The handlers of `HostService` by their path. */
export function createHostHandlers(db: LobeChatDatabase, deployment: LoopDeployment) {
  const router = createConnectRouter({
    acceptCompression: [compressionGzip],
    connect: true,
    grpc: false,
    grpcWeb: false,
    interceptors: [sanitize],
    readMaxBytes: hostMessageBytes,
    writeMaxBytes: hostMessageBytes,
  });
  router.service(HostService, hostService(db, deployment));
  return new Map(
    router.handlers.map((handler) => [
      handler.requestPath,
      createFetchHandler(handler, { httpVersion: '1.1' }),
    ]),
  );
}

export async function handleHostRpc(request: Request, deployment: LoopDeployment) {
  const handlers = createHostHandlers(await getServerDB(), deployment);
  const handle = handlers.get(new URL(request.url).pathname);
  return handle ? handle(request) : new Response(null, { status: 404 });
}
