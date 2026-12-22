import { Code, ConnectError, createConnectRouter, type Interceptor } from '@connectrpc/connect';
import { createFetchHandler } from '@connectrpc/connect/protocol';
import { compressionGzip } from '@connectrpc/connect-node';

import { getServerDB } from '@/database/core/db-adaptor';
import type { LobeChatDatabase } from '@/database/type';
import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { ActionService } from '@/server/modules/AgentLoop/proto/action_pb';
import { AdapterService, TurnService } from '@/server/modules/AgentLoop/proto/loop_pb';
import { hostPhase, hostStream } from '@/server/utils/loopHostObservation';

import { claim, receive, registerActionGroup } from './actions';
import { change } from './controlReceipt';
import { streamModel } from './modelAdapter';
import { registerRecovery } from './recoveryObjects';
import { invokeTool } from './toolAdapter';
import { registerLoopTrace } from './trace';
import { controlledTurn } from './transaction';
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
  registerRecovery(router, db, deployment);
  router.service(ActionService, {
    register: (request) =>
      hostPhase('action.register', () => registerActionGroup(db, deployment, request)),
    claim: (request) =>
      hostPhase('action.claim', () =>
        controlledTurn(
          db,
          deployment,
          request.turnId,
          change('claim', request.actionId + '/' + request.claimId, request),
          (turn) => claim(turn, deployment, request),
        ),
      ),
    recordReceipt: (request) => hostPhase('action.receipt', () => receive(db, deployment, request)),
  });
  router.service(TurnService, {
    sync: (request) => hostPhase('turn.sync', () => store.sync(request)),
    park: (request) => hostPhase('turn.park', () => store.park(request)),
    acquire: (request) => hostPhase('turn.acquire', () => store.acquire(request)),
    commit: (request) => hostPhase('turn.commit', () => store.commit(request)),
  });
  router.service(AdapterService, {
    invokeTool: (request, ctx) =>
      hostStream('tool.stream', invokeTool(db, deployment, request, ctx.signal)),
    streamModel: (request, ctx) =>
      hostStream('adapter.stream', streamModel(db, store, request, ctx.signal)),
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
