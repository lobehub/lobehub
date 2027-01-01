// @vitest-environment node
import { HostService as AgentRuntimeHostService } from '@lobechat/proto/agent-runtime/host';
import { HostService as GoApiHostService } from '@lobechat/proto/api/host';
import { ClientService, HostService } from '@lobechat/proto/oidc';
import { createTestCa, createTlsDir, type TestCa } from '@lobechat/proto/tls.testHelper';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({
  INTERNAL_RPC_PORT: 3313 as number | undefined,
  INTERNAL_RPC_TOKENS: ['oidc', 'market', 'operator', 'agent-runtime', 'api'].map((name) => ({
    name,
    token: `token-of-${name}`,
  })),
  INTERNAL_TLS_DIR: undefined as string | undefined,
  INTERNAL_TLS_PORT: 8443,
}));
vi.mock('@/envs/internalRpc', () => ({ internalRpcEnv: settings }));
vi.mock('@/server/services/oidc/host', () => ({
  oidcHost: {
    authorizeResource: async () => ({}),
    checkClientAccess: async () => ({}),
    resolveAccount: async () => ({ active: true }),
  },
}));
vi.mock('@/server/services/goApi/host', () => ({
  goApiHost: {
    authenticate: async () => ({ result: { case: 'identity', value: { userId: 'user_a' } } }),
  },
}));
// What Cloud does with a service of its own.
vi.mock('@/business/server/internalRpc/services', async () => {
  const { ClientService } = await import('@lobechat/proto/oidc');
  const { rpcService } = await import('@lobechat/proto/server');
  return {
    businessRpcServices: [
      rpcService(ClientService, {
        implementation: { setClientEnabled: async () => ({}) } as never,
      }),
    ],
  };
});
vi.mock('@/business/server/internalRpc/accessTable', async () => {
  const { ClientService } = await import('@lobechat/proto/oidc');
  return {
    businessAccessTable: Object.fromEntries(
      ClientService.methods.map(({ name }) => [
        `${ClientService.typeName}/${name}`,
        name === 'SetClientEnabled' ? ['market'] : [],
      ]),
    ),
  };
});

const forward = vi.hoisted(() => vi.fn(async () => new Response('vendor')));
vi.mock('@/business/server/agent-run/agentRuntimeModelGateway', () => ({
  forwardAgentRuntimeModelRequest: forward,
}));
// A complete deployment. The real check has tests of its own.
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (actual) => ({
  ...(await actual<object>()),
  readGoAgentRuntimeDeployment: () => ({ AGENT_RUNTIME_DEPLOYMENT_ID: 'local' }),
}));

const { createGoClient } = await import('@lobechat/proto/client');
const { openInternalTls } = await import('@lobechat/proto/tls');
const { observeInternalRequests } = await import('@/server/utils/internalRequests');
const { createStandaloneServer } = await import('../standaloneServer');
const { createInternalRpc, createInternalTlsRpc, internalRpcTemplates } = await import('./index');

const GET_ACCESS_TABLE = 'lobehub.internal.v1.AccessService/GetAccessTable';
/** Written out, not taken from the code: a changed line has to be meant. */
const EXPECTED: Record<string, string[]> = {
  'lobehub.agentruntime.v1.HostService/ExecuteTool': ['agent-runtime'],
  'lobehub.agentruntime.v1.HostService/OnTurnEvent': ['agent-runtime'],
  'lobehub.agentruntime.v1.HostService/RelayModelCall': ['agent-runtime'],
  'lobehub.api.v1.HostService/Authenticate': ['api'],
  'lobehub.oidc.v1.ClientService/SetClientEnabled': ['market'],
  'lobehub.oidc.v1.HostService/AuthorizeResource': ['oidc'],
  'lobehub.oidc.v1.HostService/CheckClientAccess': ['oidc'],
  'lobehub.oidc.v1.HostService/ResolveAccount': ['oidc'],
  'POST /internal/llm/{protocol}': ['agent-runtime'],
};
/** Where a line of the table is asked for. */
const pathOf = (method: string) =>
  method.startsWith('POST ') ? method.slice(5).replace('{protocol}', 'messages') : `/${method}`;

const call = (method: string, token: string) =>
  createInternalRpc()!.app.request(pathOf(method), {
    body: '{}',
    headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
    method: 'POST',
  });

describe('createInternalRpc', () => {
  beforeEach(() => {
    settings.INTERNAL_RPC_PORT = 3313;
  });

  it('runs only on the port in the settings', () => {
    expect(createInternalRpc()!.port).toBe(3313);

    settings.INTERNAL_RPC_PORT = undefined;
    expect(createInternalRpc()).toBeUndefined();
  });

  it.each(Object.entries(EXPECTED))('lets nobody call %s but %s', async (method, callers) => {
    const heard = vi.fn();
    const stop = observeInternalRequests(heard);
    for (const { name, token } of settings.INTERNAL_RPC_TOKENS) {
      const { status } = await call(method, token);
      if (callers.includes(name)) expect([401, 403, 404]).not.toContain(status);
      else expect(status, name).toBe(403);
      expect(heard).toHaveBeenLastCalledWith({
        accepted: callers.includes(name),
        caller: name,
        method,
        transport: 'token',
      });
    }
    expect((await call(method, 'token-of-nobody')).status).toBe(401);
    stop();
  });

  it('answers the API service in Go on each of its methods', async () => {
    for (const { name } of GoApiHostService.methods)
      expect((await call(`${GoApiHostService.typeName}/${name}`, 'token-of-api')).status).toBe(200);
  });

  it('answers the OIDC service on each of its methods', async () => {
    for (const { name } of HostService.methods)
      expect((await call(`${HostService.typeName}/${name}`, 'token-of-oidc')).status).toBe(200);
  });

  it('shows its table to every caller it knows', async () => {
    for (const { token } of settings.INTERNAL_RPC_TOKENS) {
      const table = await (await call(GET_ACCESS_TABLE, token)).json();
      expect(table).toMatchObject({ service: 'lobehub', version: expect.stringMatching(/^\d/) });
      expect(table).not.toHaveProperty('environment');
      expect(
        Object.fromEntries(
          table.rules
            .filter((it: { callers?: string[] }) => it.callers)
            .map((it: { callers: string[]; method: string }) => [it.method, it.callers]),
        ),
      ).toEqual(EXPECTED);
      expect(table.rules.filter((it: { anyService?: boolean }) => it.anyService)).toEqual([
        { anyService: true, method: GET_ACCESS_TABLE },
      ]);
    }
    expect((await call(GET_ACCESS_TABLE, 'token-of-nobody')).status).toBe(401);
  });

  it('names the services of the deployment in the metrics', () => {
    expect(internalRpcTemplates).toContain('/lobehub.oidc.v1.ClientService/[method]');
  });
});

describe('createInternalTlsRpc', () => {
  let ca: TestCa;
  const cleanups: (() => unknown)[] = [];

  beforeAll(async () => {
    ca = await createTestCa();
  });
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    vi.restoreAllMocks();
  });

  const serve = async () => {
    settings.INTERNAL_TLS_DIR ??= createTlsDir(await ca.production('lobehub'), ca);
    const { app, port, tls } = createInternalTlsRpc()!;
    expect(port).toBe(8443);
    const server = createStandaloneServer(app, {
      host: '127.0.0.1',
      keepAliveTimeoutMs: 1000,
      port: 0,
      tls,
    });
    await server.listen();
    cleanups.push(() => server.close());
    const address = server.server.address();
    return `https://localhost:${typeof address === 'object' && address?.port}`;
  };
  const certificateOf = async (service: string, environment = 'production', root = ca) => {
    const leaf = await root.issue([`spiffe://${environment}.lobehub.internal/${service}`]);
    const tls = openInternalTls(createTlsDir(leaf, ca));
    cleanups.push(tls.close);
    return tls;
  };

  it('does not run without a certificate', () => {
    expect(createInternalTlsRpc()).toBeUndefined();
  });

  it('asks the same table, by the certificate alone', async () => {
    const baseUrl = await serve();
    const post = async (service: string, method: string, environment?: string) => {
      const tls = await certificateOf(service, environment);
      const response = await tls.fetch(`${baseUrl}${pathOf(method)}`, {
        body: '{}',
        headers: {
          // Neither of them says who it is here.
          'authorization': 'Bearer token-of-agent-runtime',
          'caller': 'agent-runtime',
          'content-type': 'application/json',
        },
        method: 'POST',
      });
      return { body: await response.text(), status: response.status };
    };

    for (const [method, callers] of Object.entries(EXPECTED))
      for (const service of ['oidc', 'market', 'operator', 'agent-runtime']) {
        const { status } = await post(service, method);
        if (callers.includes(service)) expect([401, 403, 404]).not.toContain(status);
        else expect(status, `${service} ${method}`).toBe(403);
      }
    // One that the table does not name may still read it, but not from another environment.
    const { body } = await post('stranger', GET_ACCESS_TABLE);
    expect(JSON.parse(body)).toMatchObject({ environment: 'production', service: 'lobehub' });
    expect((await post('operator', GET_ACCESS_TABLE, 'staging')).status).toBe(401);
    expect((await post('agent-runtime', 'made-up')).status).toBe(404);
    expect(forward).toHaveBeenLastCalledWith(expect.any(Request), {
      deploymentId: 'local',
      protocol: 'messages',
    });
  });

  it('serves the clients of this repository', async () => {
    const baseUrl = await serve();
    const as = async (service: string) => ({ baseUrl, tls: await certificateOf(service) });

    await expect(
      createGoClient(HostService, await as('oidc')).resolveAccount({ accountId: 'a' }),
    ).resolves.toMatchObject({ active: true });
    await expect(
      createGoClient(AgentRuntimeHostService, await as('oidc')).onTurnEvent({}),
    ).rejects.toThrow('not for oidc');
    await expect(
      createGoClient(ClientService, await as('market')).setClientEnabled({}),
    ).resolves.toBeDefined();
  });

  it('does not let a token in without a certificate, or with one of another root', async () => {
    const baseUrl = await serve();
    const heard = vi.fn();
    cleanups.push(observeInternalRequests(heard));
    const options = {
      body: '{}',
      headers: { 'authorization': 'Bearer token-of-oidc', 'content-type': 'application/json' },
      method: 'POST',
    };
    const url = `${baseUrl}/lobehub.oidc.v1.HostService/ResolveAccount`;
    const stranger = await certificateOf('oidc', 'production', await createTestCa());

    await expect(stranger.fetch(url, options)).rejects.toThrow();
    const { request } = await import('node:https');
    await expect(
      new Promise((resolve, reject) => {
        request(url, { ...options, agent: false, ca: ca.pem }, resolve)
          .on('error', reject)
          .end('{}');
      }),
    ).rejects.toThrow();
    expect(heard).not.toHaveBeenCalled();
  });
});
