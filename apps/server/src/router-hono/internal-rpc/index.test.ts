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

const { createInternalRpc } = await import('./index');

const resolveAccount = (token: string) =>
  createInternalRpc()!.app.request('/lobehub.oidc.v1.HostService/ResolveAccount', {
    body: '{"accountId":"a"}',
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

  it('tells who a user is to the OIDC service only', async () => {
    await expect((await resolveAccount('token-of-oidc')).json()).resolves.toEqual({ active: true });
    expect((await resolveAccount('token-of-other')).status).toBe(403);
    expect((await resolveAccount('token-of-nobody')).status).toBe(401);
  });
});
