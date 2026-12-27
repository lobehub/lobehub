import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({
  INTERNAL_RPC_PORT: undefined as number | undefined,
  INTERNAL_RPC_TOKENS: [
    { name: 'oidc', token: 'token-of-oidc' },
    { name: 'loop', token: 'token-of-loop' },
  ],
}));
vi.mock('@/envs/internalRpc', () => ({ internalRpcEnv: settings }));
vi.mock('@/server/services/oidc/host', () => ({
  oidcHost: { resolveAccount: async () => ({ active: true }) },
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => ({}) }));

const { createInternalRpc, internalRpcTemplates } = await import('./index');

const call = (path: string, token: string) =>
  createInternalRpc()!.app.request(path, {
    body: '{}',
    headers: { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' },
    method: 'POST',
  });
const onTurnEvent = (token: string) => call('/lobehub.loop.v1.HostService/OnTurnEvent', token);

describe('the service of the execution engine', () => {
  beforeEach(() => {
    settings.INTERNAL_RPC_PORT = 3313;
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers the execution engine, where there is one, and nobody else', async () => {
    const refused = await onTurnEvent('token-of-loop');
    await expect(refused.json()).resolves.toMatchObject({ code: 'unimplemented' });

    for (const [name, value] of Object.entries({
      APP_URL: 'http://localhost:3010',
      INTERNAL_RPC_PORT: '3313',
      INTERNAL_RPC_TOKENS: `loop=${'h'.repeat(32)}`,
      LOOP_DEPLOYMENT_ID: 'local',
      LOOP_ENABLED_AGENTS: 'test',
      LOOP_ENABLED_USERS: 'owner',
      LOOP_GATEWAY_JWT_SECRET: 'j'.repeat(32),
      LOOP_GATEWAY_URL: 'http://localhost:8001/',
      LOOP_SERVICE_TOKEN: 's'.repeat(32),
      LOOP_WORKER_URL: 'http://localhost:8002/',
    }))
      vi.stubEnv(name, value);
    const response = await onTurnEvent('token-of-loop');
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'invalid_argument' });

    expect((await onTurnEvent('token-of-oidc')).status).toBe(403);
    expect(
      (await call('/lobehub.oidc.v1.HostService/ResolveAccount', 'token-of-loop')).status,
    ).toBe(403);
    expect((await onTurnEvent('token-of-nobody')).status).toBe(401);
    expect((await call('/lobehub.loop.v1.HostService/Other', 'token-of-loop')).status).toBe(404);
    expect(internalRpcTemplates).toContain('/lobehub.loop.v1.HostService/[method]');
  });
});
