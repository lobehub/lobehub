import { CURRENT_VERSION } from '@lobechat/const';
import { HostService as AgentRuntimeHostService } from '@lobechat/proto/agent-runtime/host';
import { HostService as GoApiHostService } from '@lobechat/proto/api/host';
import { HostService as OIDCHostService } from '@lobechat/proto/oidc';
import {
  accessService,
  createCertificateRpcHandler,
  createRpcHandler,
  rpcService,
} from '@lobechat/proto/server';
import { Hono } from 'hono';

import { businessRpcServices } from '@/business/server/internalRpc/services';
import { internalRpcEnv } from '@/envs/internalRpc';
import { internalTls } from '@/libs/internalTls';
import {
  agentRuntimeHost,
  agentRuntimeHostOptions,
} from '@/server/services/goAgentRuntime/host/rpc';
import { goApiHost } from '@/server/services/goApi/host';
import { oidcHost } from '@/server/services/oidc/host';
import { countInternalRequest } from '@/server/utils/internalRequests';
import { requestScope } from '@/server/utils/requestScope';

import { internalModelGateway } from '../goAgentRuntime';
import type { CallerBindings } from '../standaloneServer';
import { accessTable } from './accessTable';

/**
 * Every ConnectRPC service that this server offers to LobeHub's other services. The Protobuf
 * package tells them apart, so a new one is one more line here, and one for each of its methods in
 * `accessTable.ts`.
 */
const services = [
  accessService(accessTable, () => ({
    environment: internalTls()?.identity.environment,
    service: 'lobehub',
    version: CURRENT_VERSION,
  })),
  rpcService(OIDCHostService, { implementation: oidcHost }),
  rpcService(GoApiHostService, { implementation: goApiHost }),
  rpcService(AgentRuntimeHostService, {
    implementation: agentRuntimeHost,
    options: agentRuntimeHostOptions,
  }),
  ...businessRpcServices,
];

/** What is not an RPC. It has lines in the table as well. */
const routes = [internalModelGateway];

/** The labels of the calls in the metrics. */
export const internalRpcTemplates = services.map(({ typeName }) => `/${typeName}/[method]`);

/**
 * They act for any user the caller names, so they are served only on a port of their own, which is
 * not for the public. Without that port in the settings they do not run.
 */
export const createInternalRpc = () => {
  const { INTERNAL_RPC_PORT: port, INTERNAL_RPC_TOKENS: credentials } = internalRpcEnv;
  if (port === undefined) return;

  const answer = createRpcHandler({
    credentials,
    onRequest: countInternalRequest,
    routes,
    services,
    table: accessTable,
  });
  const app = new Hono().use('*', requestScope()).post('*', (c) => answer(c.req.raw));
  return { app, port };
};

/**
 * The same services for callers that show a certificate, on a port of its own. Without a certificate
 * of this server there is no such port.
 */
export const createInternalTlsRpc = () => {
  const tls = internalTls();
  if (!tls) return;

  const answer = createCertificateRpcHandler({
    onRequest: countInternalRequest,
    routes,
    services,
    table: accessTable,
  });
  const app = new Hono<{ Bindings: CallerBindings }>()
    .use('*', requestScope())
    .post('*', (c) => answer(c.req.raw, c.env.caller));
  return { app: app as unknown as Hono, port: internalRpcEnv.INTERNAL_TLS_PORT, tls };
};
