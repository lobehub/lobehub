import type { RpcService } from '@lobechat/proto/server';

/**
 * ConnectRPC services that a deployment adds to the internal port, next to those of this server.
 * `rpcService` makes one. Default: none.
 */
export const businessRpcServices: readonly RpcService[] = [];
