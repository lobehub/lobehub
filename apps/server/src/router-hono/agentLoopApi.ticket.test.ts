// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';

import { createLambdaContext } from '@/libs/trpc/lambda/context';

import agentLoopApi from './agentLoopApi';

const { findActive } = vi.hoisted(() => ({ findActive: vi.fn() }));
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
    findActive = findActive;
  },
}));
vi.mock('@/server/modules/AgentLoop/configuration', async (original) => {
  const deployment = {
    LOOP_DEVICE_GATEWAY_URL: 'https://devices.test',
    LOOP_DEVICE_RECEIPT_TOKEN: 'r'.repeat(32),
    LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  };
  return {
    ...(await original<object>()),
    readLoopDeployment: () => deployment,
    requireLoopDeployment: () => deployment,
  };
});

const ask = async (deviceId: string) => {
  const response = await agentLoopApi.request('/tickets/terminal', {
    body: JSON.stringify({ access: 'write', deviceId, terminalId: 'terminal' }),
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
  findActive.mockResolvedValue(undefined);
});

it('tells a member without a grant that a shared device needs approval', async () => {
  expect(await ask('shared')).toEqual([
    403,
    { error: 'FORBIDDEN', message: expect.stringContaining('needs approval') },
  ]);
  expect(findActive).toHaveBeenCalledWith('shared', 'member');
});

it('does not say so of a device that approval cannot open', async () => {
  const [status, body] = await ask('private');
  expect([403, 404]).toContain(status);
  expect(body).not.toHaveProperty('message');
});
