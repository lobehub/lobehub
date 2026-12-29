import { requiredApiKeyScopeForTrpc, TRPC_NAMESPACE_API_KEY_RULES } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { lambdaRouter } from '@/server/routers/lambda';
import { toolsRouter } from '@/server/routers/tools';
import { goAgentRuntimeHttpApi } from '@/server/services/goAgentRuntime/api';

/**
 * The API key scope guard (`apiKeyScopeGuard`) denies any namespace missing
 * from `TRPC_NAMESPACE_API_KEY_RULES` — fail closed. That is the safe default
 * for restricted keys, but it must never happen *silently*: a newly mounted
 * router has to be consciously categorized (open / blocked / scoped).
 *
 * If this test fails, add the new namespace to
 * `packages/const/src/apiKeyScope.ts`.
 */
const namespacesOf = (router: { _def: { procedures: Record<string, unknown> } }) => {
  const namespaces = new Set<string>();
  for (const path of Object.keys(router._def.procedures)) {
    namespaces.add(path.split('.')[0]);
  }
  return namespaces;
};

describe('API key scope namespace coverage', () => {
  it('every lambda router namespace is categorized', () => {
    const uncategorized = [...namespacesOf(lambdaRouter)].filter(
      (ns) => !(ns in TRPC_NAMESPACE_API_KEY_RULES),
    );

    expect(uncategorized).toEqual([]);
  });

  it('every tools router namespace is categorized', () => {
    const uncategorized = [...namespacesOf(toolsRouter)].filter(
      (ns) => !(ns in TRPC_NAMESPACE_API_KEY_RULES),
    );

    expect(uncategorized).toEqual([]);
  });
});

/**
 * What does the same on the previous engine. A restricted key or a run may do no more to a turn of
 * the Go engine than to any other run, and a run follows both alike. Undefined is for what only the
 * app does: it stays closed. A new procedure has to be added here, with what it corresponds to.
 *
 * Stopping, approving and steering are not among them: `aiAgent` and `agentSteerQueue` do that for
 * both engines.
 */
const counterparts: Record<string, string | undefined> = {
  // Both carry what a client got from a tool. The previous engine takes it over the user's socket.
  claim: 'aiAgent.issueGatewayUserToken',
  receipt: 'aiAgent.issueGatewayUserToken',
  // A stop goes through `aiAgent.interruptTask`. Nothing switched the model of a run before.
  command: undefined,
  contextSummary: undefined,
  previewContext: undefined,
  threadRun: 'aiAgent.refreshGatewayToken',
  ticket: 'aiAgent.getOperationStreamHistory',
  view: 'aiAgent.getOperationStreamHistory',
};

describe('API key scopes of the Go engine', () => {
  const procedures = lambdaRouter._def.procedures as unknown as Record<
    string,
    { _def: { type: 'mutation' | 'query' } }
  >;
  const required = (path: string) => requiredApiKeyScopeForTrpc(path, procedures[path]._def.type);
  const names = Object.keys(procedures)
    .filter((path) => path.startsWith('goAgentRuntime.'))
    .map((path) => path.slice('goAgentRuntime.'.length));

  it('every procedure is compared with the previous engine', () => {
    expect(names.sort()).toEqual(Object.keys(counterparts).sort());
  });

  it.each(Object.entries(counterparts))('%s needs no less than %s', (name, counterpart) => {
    const old = counterpart ? required(counterpart) : { blocked: true as const };
    expect(required(`goAgentRuntime.${name}`)).toEqual(
      // The previous engine hands out what a run says for `agent:read` alone.
      'scopes' in old ? { scopes: [...old.scopes, 'chat:read'] } : old,
    );
  });

  // Their paths have no namespace, because only the HTTP adapter calls them.
  it.each(Object.keys(goAgentRuntimeHttpApi._def.procedures))(
    'keeps the adapter %s closed',
    (path) => {
      expect(requiredApiKeyScopeForTrpc(path, 'mutation')).toEqual({ blocked: true });
    },
  );
});
