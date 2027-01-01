import { type AccessTable, ANY_SERVICE } from '@lobechat/proto/server';

import { businessAccessTable } from '@/business/server/internalRpc/accessTable';

/** What the engine in Go asks this server for. */
export const agentRuntimeAccessTable: AccessTable = {
  'lobehub.agentruntime.v1.HostService/ExecuteTool': ['agent-runtime'],
  'lobehub.agentruntime.v1.HostService/OnTurnEvent': ['agent-runtime'],
  'lobehub.agentruntime.v1.HostService/RelayModelCall': ['agent-runtime'],
  // Models that the deployment pays for.
  'POST /internal/llm/{protocol}': ['agent-runtime'],
};

/**
 * Which of LobeHub's services may call which method of this server, whether they show a certificate
 * or a token. A name proves a service, not a user: a method that is told a user acts for that one.
 */
export const accessTable: AccessTable = {
  // Answers with this table.
  'lobehub.internal.v1.AccessService/GetAccessTable': [ANY_SERVICE],
  ...agentRuntimeAccessTable,
  'lobehub.api.v1.HostService/Authenticate': ['api'],
  'lobehub.oidc.v1.HostService/AuthorizeResource': ['oidc'],
  'lobehub.oidc.v1.HostService/CheckClientAccess': ['oidc'],
  'lobehub.oidc.v1.HostService/ResolveAccount': ['oidc'],
  ...businessAccessTable,
};
