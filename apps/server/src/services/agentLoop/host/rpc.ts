import { Code, ConnectError } from '@connectrpc/connect';
import { compressionGzip } from '@connectrpc/connect-node';
import type { HostService } from '@lobechat/proto/loop/host';
import type { RpcServiceOptions, ServiceImpl } from '@lobechat/proto/server';

import { getServerDB } from '@/database/core/db-adaptor';
import { readLoopDeployment } from '@/server/modules/AgentLoop/configuration';
import { isStopping } from '@/server/utils/shutdown';

import { hostService } from './service';

/** Images and device results come and go in one message. */
const messageBytes = 64 * 1024 * 1024;

export const loopHostOptions: RpcServiceOptions = {
  acceptCompression: [compressionGzip],
  readMaxBytes: messageBytes,
  writeMaxBytes: messageBytes,
};

const current = async () => {
  const deployment = readLoopDeployment();
  if (!deployment) throw new ConnectError('The engine is off here', Code.Unimplemented);
  return hostService(await getServerDB(), deployment);
};

/** Go repeats a call that ends as unavailable, and takes any other code for an answer. */
const failed = (error: unknown) => {
  if (error instanceof ConnectError) return error;
  console.error('[AgentLoop] Cannot answer the engine', error);
  return new ConnectError('Agent service unavailable', Code.Unavailable);
};

/** What the execution engine asks this server for: the tools and the events of its turns. */
export const loopHost: ServiceImpl<typeof HostService> = {
  async *executeTool(request, context) {
    // This port stays open until the last request of the application is done, which can take an
    // hour. The engine finds another server for a tool that has not begun.
    if (isStopping()) throw new ConnectError('This server is stopping', Code.Unavailable);
    try {
      const service = await current();
      yield* service.executeTool(request, context);
    } catch (error) {
      throw failed(error);
    }
  },
  async *relayModelCall(request, context) {
    // The engine finds another server, and the device never hears of this one.
    if (isStopping()) throw new ConnectError('This server is stopping', Code.Unavailable);
    try {
      const service = await current();
      yield* service.relayModelCall(request, context);
    } catch (error) {
      throw failed(error);
    }
  },
  async onTurnEvent(event, context) {
    try {
      const service = await current();
      return await service.onTurnEvent(event, context);
    } catch (error) {
      throw failed(error);
    }
  },
};
