import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({
  INTERNAL_RPC_PORT: undefined as number | undefined,
  INTERNAL_RPC_TOKENS: [
    { name: 'oidc', token: 'token-of-oidc' },
    { name: 'other', token: 'token-of-other' },
  ],
}));
vi.mock('@/envs/internalRpc', () => ({ internalRpcEnv: settings }));
vi.mock('@/server/services/oidc/host', () => ({
  oidcHost: { resolveAccount: async () => ({ active: true }) },
}));
vi.mock('@/business/server/internalRpc/services', async () => {
  const { ClientService } = await import('@lobechat/proto/oidc');
  const { rpcService } = await import('@lobechat/proto/server');
  return {
    businessRpcServices: [
      rpcService(ClientService, {
        callers: ['other'],
        implementation: { setClientEnabled: async () => ({}) } as never,
      }),
    ],
  };
});

const { createInternalRpc, internalRpcTemplates } = await import('./index');

const call = (method: string, token: string, body = '{}') =>
  createInternalRpc()!.app.request(`/lobehub.oidc.v1.${method}`, {
    body,
    headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
    method: 'POST',
  });
const resolveAccount = (token: string) =>
  call('HostService/ResolveAccount', token, '{"accountId":"a"}');

describe('createInternalRpc', () => {
  beforeEach(() => {
    settings.INTERNAL_RPC_PORT = 3313;
  });

  it('runs only on the port in the settings', () => {
    expect(createInternalRpc()!.port).toBe(3313);

    settings.INTERNAL_RPC_PORT = undefined;
    expect(createInternalRpc()).toBeUndefined();
  });

  it('tells who a user is to the OIDC service only', async () => {
    await expect((await resolveAccount('token-of-oidc')).json()).resolves.toEqual({ active: true });
    expect((await resolveAccount('token-of-other')).status).toBe(403);
    expect((await resolveAccount('token-of-nobody')).status).toBe(401);
  });

  it('offers the services of the deployment to the callers they name', async () => {
    const enable = (token: string) => call('ClientService/SetClientEnabled', token);

    expect((await enable('token-of-other')).status).toBe(200);
    expect((await enable('token-of-oidc')).status).toBe(403);
    expect((await enable('token-of-nobody')).status).toBe(401);
    expect(internalRpcTemplates).toContain('/lobehub.oidc.v1.ClientService/[method]');
  });
});
