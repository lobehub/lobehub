// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

import { createLambdaContext } from '@/libs/trpc/lambda/context';

import goAgentRuntimeApi from './goAgentRuntimeApi';

const { acquireActive, findActive, resolveCallableDevice, issueCanonicalDeviceTicket } = vi.hoisted(
  () => ({
    acquireActive: vi.fn(),
    findActive: vi.fn(),
    issueCanonicalDeviceTicket: vi.fn(),
    resolveCallableDevice: vi.fn(),
  }),
);
vi.mock('@/server/services/deviceAccess', () => ({
  DeviceAccessResolver: class {
    resolveCallableDevice = resolveCallableDevice;
  },
}));
vi.mock('@/server/modules/GoAgentRuntime/tickets', async (original) => ({
  ...(await original<object>()),
  issueCanonicalDeviceTicket,
}));
vi.mock('@/libs/trpc/lambda/context', () => ({ createLambdaContext: vi.fn() }));
vi.mock('@/libs/trpc/lambda/middleware', async (original) => ({
  ...(await original<object>()),
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (original) => {
  const { trpc } = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return { ...(await original<object>()), wsCompatProcedure: trpc.procedure };
});
vi.mock('@/database/models/device', async (original) => ({
  ...(await original<object>()),
  DeviceModel: class {
    async findWorkspaceDeviceById(deviceId: string) {
      const visibility = deviceId === 'shared' ? 'public' : 'private';
      return { deviceId, userId: 'owner', visibility, workspaceId: 'team' };
    }
  },
}));
vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    acquireActive = acquireActive;
    findActive = findActive;
  },
  resolveExecCallerContext: async (_: unknown, { operationId }: { operationId?: string }) =>
    operationId ? { operationId } : {},
}));
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => {
  const deployment = {
    AGENT_RUNTIME_DEVICE_GRANT_TOKEN: 'd'.repeat(32),
    AGENT_RUNTIME_DEVICE_GATEWAY_URL: 'https://devices.test',
    AGENT_RUNTIME_DEVICE_RECEIPT_TOKEN: 'r'.repeat(32),
  };
  return {
    ...(await original<object>()),
    readGoAgentRuntimeDeployment: () => deployment,
    requireGoAgentRuntimeDeployment: () => deployment,
  };
});

const ask = async (deviceId: string, access = 'write') => {
  const response = await goAgentRuntimeApi.request('/tickets/terminal', {
    body: JSON.stringify({ access, deviceId, terminalId: 'terminal' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  return [response.status, await response.json()];
};

beforeEach(() => {
  vi.mocked(createLambdaContext).mockResolvedValue({
    userId: 'member',
    workspaceId: 'team',
    workspaceRole: 'member',
  } as never);
  acquireActive.mockResolvedValue(undefined);
  findActive.mockResolvedValue(undefined);
});

it('tells a member without a grant that a shared device needs approval', async () => {
  expect(await ask('shared')).toEqual([
    403,
    { error: 'FORBIDDEN', message: expect.stringContaining('needs approval') },
  ]);
  expect(acquireActive).toHaveBeenCalledWith('shared', 'member', {});
});

it('asks on behalf of the run whose token made the call, and uses nothing up to follow output', async () => {
  vi.mocked(createLambdaContext).mockResolvedValue({
    oidcAuth: { operation_id: 'op_1798459200000_agt_a_tpc_asked_go_0123456789abcdef' },
    userId: 'member',
    workspaceId: 'team',
    workspaceRole: 'member',
  } as never);
  expect((await ask('shared'))[0]).toBe(403);
  const run = { operationId: 'op_1798459200000_agt_a_tpc_asked_go_0123456789abcdef' };
  expect(acquireActive).toHaveBeenCalledWith('shared', 'member', run);
  acquireActive.mockClear();
  expect((await ask('shared', 'read'))[0]).toBe(403);
  expect(findActive).toHaveBeenCalledWith('shared', 'member', run);
  expect(acquireActive).not.toHaveBeenCalled();
});

it('does not say so of a device that approval cannot open', async () => {
  const [status, body] = await ask('private');
  expect([403, 404]).toContain(status);
  expect(body).not.toHaveProperty('message');
});

it('issues a canonical device ticket when mode is canonical and caller can manage the device', async () => {
  resolveCallableDevice.mockResolvedValue({
    allowed: true,
    owner: { ownerId: 'member', ownerType: 'user' },
    routingTargets: { canonicalDeviceId: 'canon-laptop', legacyDeviceId: 'legacy-ws-laptop' },
  });
  issueCanonicalDeviceTicket.mockResolvedValue({
    expiresAtMs: 1_800_000_000_000,
    token: 'canonical-jwt',
  });

  const response = await goAgentRuntimeApi.request('/tickets/device', {
    body: JSON.stringify({ deviceId: 'legacy-ws-laptop', mode: 'canonical' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    deviceId: 'canon-laptop',
    expiresAtMs: 1_800_000_000_000,
    gatewayUrl: 'https://devices.test',
    mode: 'canonical',
    token: 'canonical-jwt',
  });
  expect(issueCanonicalDeviceTicket).toHaveBeenCalledWith({
    deviceId: 'canon-laptop',
    ownerId: 'member',
    ownerType: 'user',
    subject: 'member',
  });
});

it('rejects canonical device tickets when DeviceAccessResolver denies access', async () => {
  resolveCallableDevice.mockResolvedValue({
    allowed: false,
    code: 'HIDDEN_BRAIN',
    reason: 'hidden brain',
  });
  const response = await goAgentRuntimeApi.request('/tickets/device', {
    body: JSON.stringify({ deviceId: 'brain-1', mode: 'canonical' }),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
  expect(response.status).toBe(403);
});
