import { HostService as LoopHostService } from '@lobechat/proto/loop/host';
import { HostService as OIDCHostService } from '@lobechat/proto/oidc';
import { createRpcHandler, rpcService } from '@lobechat/proto/server';
import { Hono } from 'hono';

import { businessRpcServices } from '@/business/server/internalRpc/services';
import { internalRpcEnv } from '@/envs/internalRpc';
import { loopHost, loopHostOptions } from '@/server/services/agentLoop/host/rpc';
import { oidcHost } from '@/server/services/oidc/host';
import { requestScope } from '@/server/utils/requestScope';

/**
 * Every ConnectRPC service that this server offers to LobeHub's other services. The Protobuf
 * package tells them apart, so a new one is one more line here.
 */
const services = [
  rpcService(OIDCHostService, { callers: ['oidc'], implementation: oidcHost }),
  rpcService(LoopHostService, {
    callers: ['agent-runtime'],
    implementation: loopHost,
    options: loopHostOptions,
  }),
  ...businessRpcServices,
];

/** The labels of the calls in the metrics. */
export const internalRpcTemplates = services.map(({ typeName }) => `/${typeName}/[method]`);

/**
 * They act for any user the caller names, so they are served only on a port of their own, which is
 * not for the public. Without that port in the settings they do not run.
 */
export const createInternalRpc = () => {
  const { INTERNAL_RPC_PORT: port, INTERNAL_RPC_TOKENS: credentials } = internalRpcEnv;
  if (port === undefined) return;

  const answer = createRpcHandler({ credentials, services });
  const app = new Hono().use('*', requestScope()).post('*', (c) => answer(c.req.raw));
  return { app, port };
};
