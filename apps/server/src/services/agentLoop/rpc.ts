import { Code, ConnectError, createConnectRouter, type Interceptor } from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import { compressionGzip } from '@connectrpc/connect-node';

import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ActionService } from '@/server/modules/AgentLoop/proto/action_pb';
import { AdapterService, TurnService } from '@/server/modules/AgentLoop/proto/loop_pb';

import { claim, receive, register } from './actions';
import { streamModel } from './modelAdapter';
import { invokeTool } from './toolAdapter';
import { registerLoopTrace } from './trace';
import { withLockedTurn } from './transaction';
import { TurnStore } from './turnStore';

const sanitize: Interceptor = (next) => async (request) => {
  try {
    return await next(request);
  } catch (error) {
    if (error instanceof ConnectError) throw error;
    throw new ConnectError('Agent service unavailable', Code.Unavailable);
  }
};

export function createLoopHandlers(db: LobeChatDatabase, deployment: LoopDeployment) {
  const store = new TurnStore(db, deployment);
  const router = createConnectRouter({
    acceptCompression: [compressionGzip],
    connect: true,
    grpc: false,
    grpcWeb: false,
    interceptors: [sanitize],
    readMaxBytes: 8 * 1024 * 1024,
    writeMaxBytes: 8 * 1024 * 1024,
  });
  registerLoopTrace(router, db, deployment);
  router.service(ActionService, {
    register: (request) =>
      withLockedTurn(db, deployment, request.turnId, (turn) => register(turn, request)),
    claim: (request) =>
      withLockedTurn(db, deployment, request.turnId, (turn) => claim(turn, deployment, request)),
    recordReceipt: (request) => receive(db, deployment, request),
  });
  router.service(TurnService, {
    sync: (request) => store.sync(request),
    park: (request) => store.park(request),
    acquire: (request) => store.acquire(request),
    commit: (request) => store.commit(request),
  });
  router.service(AdapterService, {
    invokeTool: (request, ctx) => invokeTool(db, deployment, request, ctx.signal),
    streamModel: (request, ctx) => streamModel(db, store, request, ctx.signal),
  });
  return new Map(
    router.handlers.map((handler) => [
      handler.requestPath,
      createFetchHandler(handler, { httpVersion: '1.1' }),
    ]),
  );
}

export async function handleLoopRpc(request: Request, deployment: LoopDeployment) {
  const handlers = createLoopHandlers(await getServerDB(), deployment);
  const handle = handlers.get(new URL(request.url).pathname);
  return handle ? handle(request) : new Response(null, { status: 404 });
}
