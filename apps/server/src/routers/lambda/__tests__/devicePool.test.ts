// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

// Stand-in for Cloud's role gate (the OSS one is a no-op): the test caller
// states its role, so the procedures prove they ask for `admin`.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const rank = { admin: 3, member: 2, owner: 4, viewer: 1 } as const;
  return {
    // A non-member's workspace header is dropped: personal scope.
    cloudWorkspaceAuth: trpc.middleware(async ({ ctx, next }) =>
      (ctx as any).workspaceRole === 'outsider'
        ? next({ ctx: { workspaceId: undefined, workspaceRole: undefined } })
        : next(),
    ),
    requireWorkspaceRoleWhenScoped: (minRole: keyof typeof rank) =>
      trpc.middleware(async ({ ctx, next }) => {
        const { workspaceId, workspaceRole } = ctx as any;
        if (workspaceId && rank[workspaceRole as keyof typeof rank] < rank[minRole])
          throw new TRPCError({ code: 'FORBIDDEN', message: `Requires ${minRole}` });
        return next();
      }),
  };
});

vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: {} }));

const pool = {
  create: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
  listBindings: vi.fn(),
  removeMember: vi.fn(),
  removeMemberById: vi.fn(),
  reorderMembers: vi.fn(),
  setMember: vi.fn(),
  update: vi.fn(),
};
vi.mock('@/database/models/agentDevicePool', () => ({
  AgentDevicePoolModel: vi.fn(function () {
    return pool;
  }),
}));

const devices = { queryPersonal: vi.fn(), queryWorkspaceDevices: vi.fn() };
vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn(function () {
    return devices;
  }),
}));

const resolveDeviceRowId = vi.fn();
vi.mock('@/server/services/agentQuota/resolveDeviceRowId', () => ({
  resolveDeviceRowId: (...args: unknown[]) => resolveDeviceRowId(...args),
}));

const listStatuses = vi.fn();
vi.mock('@/server/services/agentDevicePool', () => ({
  AgentDevicePoolService: vi.fn(function () {
    return { listStatuses };
  }),
}));

const { devicePoolRouter } = await import('../devicePool');

const POOL_ID = '6f1c1a8e-5b0e-4b7a-9d55-2f0c3c0b2a11';

const caller = (role?: string) =>
  devicePoolRouter.createCaller({
    serverDB: {},
    userId: 'user-1',
    ...(role && { workspaceId: 'ws-1', workspaceRole: role }),
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  resolveDeviceRowId.mockImplementation(async (_m, _ws, id: string) =>
    id === 'unknown' ? undefined : `row-${id}`,
  );
});

describe('devicePoolRouter', () => {
  it('lists pools with members, marking the ones the scheduler cannot use', async () => {
    pool.list.mockResolvedValue([
      {
        id: POOL_ID,
        members: [
          { deviceId: 'row-a', id: 'm1', priority: 0 },
          // Made private by its enroller (the caller): visible, never scheduled.
          { deviceId: 'row-own-private', id: 'm2', priority: 1 },
          // Made private by another member: the caller cannot see it.
          { deviceId: 'row-gone', id: 'm3', priority: 2 },
        ],
        name: 'Team',
      },
    ]);
    pool.listBindings.mockResolvedValue({ [POOL_ID]: { agents: [], hiddenCount: 2 } });
    devices.queryWorkspaceDevices.mockResolvedValue([
      {
        deviceId: 'gw-a',
        friendlyName: null,
        hostname: 'box-a',
        id: 'row-a',
        platform: 'linux',
        visibility: 'public',
      },
      {
        deviceId: 'gw-p',
        friendlyName: 'Mine',
        hostname: null,
        id: 'row-own-private',
        platform: 'darwin',
        visibility: 'private',
      },
    ]);

    const [listed] = await caller('member').list();

    expect(listed.bindings).toEqual({ agents: [], hiddenCount: 2 });
    expect(listed.members).toEqual([
      {
        available: true,
        deviceId: 'row-a',
        gatewayDeviceId: 'gw-a',
        id: 'm1',
        name: 'box-a',
        platform: 'linux',
        priority: 0,
      },
      expect.objectContaining({ available: false, gatewayDeviceId: 'gw-p', id: 'm2' }),
      expect.objectContaining({ available: false, gatewayDeviceId: null, id: 'm3', name: null }),
    ]);
    expect(devices.queryPersonal).not.toHaveBeenCalled();
  });

  it('lets a workspace member read but only an admin change a pool', async () => {
    listStatuses.mockResolvedValue({});
    await expect(caller('member').listStatuses()).resolves.toEqual({});

    await expect(caller('member').create({ name: 'Team' })).rejects.toThrow('Requires admin');
    await expect(caller('member').setMember({ deviceId: 'gw-a', poolId: POOL_ID })).rejects.toThrow(
      'Requires admin',
    );
    expect(pool.create).not.toHaveBeenCalled();
    expect(pool.setMember).not.toHaveBeenCalled();

    pool.create.mockResolvedValue({ id: POOL_ID });
    await caller('admin').create({ name: ' Team ' });
    expect(pool.create).toHaveBeenCalledWith({ name: 'Team' });
  });

  it('lets a personal user manage their own pools', async () => {
    pool.setMember.mockResolvedValue({ id: 'm1' });

    await caller().setMember({ deviceId: 'gw-laptop', paused: true, poolId: POOL_ID });

    expect(pool.setMember).toHaveBeenCalledWith(POOL_ID, 'row-gw-laptop', { paused: true });
  });

  it('refuses a device or pool outside the scope', async () => {
    await expect(
      caller('admin').setMember({ deviceId: 'unknown', poolId: POOL_ID }),
    ).rejects.toThrow('Device not found');

    pool.setMember.mockResolvedValue(undefined);
    await expect(caller('admin').setMember({ deviceId: 'gw-a', poolId: POOL_ID })).rejects.toThrow(
      'Device pool or shared device not found',
    );
  });

  it('reorders by gateway id in one device read, and removes by device or member', async () => {
    devices.queryWorkspaceDevices.mockResolvedValue([
      { deviceId: 'gw-a', id: 'row-a' },
      { deviceId: 'gw-b', id: 'row-b' },
    ]);
    pool.reorderMembers.mockResolvedValue([]);
    await caller('admin').reorderMembers({
      deviceIds: ['gw-b', 'unknown', 'gw-a'],
      poolId: POOL_ID,
    });
    expect(pool.reorderMembers).toHaveBeenCalledWith(POOL_ID, ['row-b', 'row-a']);
    expect(devices.queryWorkspaceDevices).toHaveBeenCalledTimes(1);
    expect(resolveDeviceRowId).not.toHaveBeenCalled();

    await caller('admin').removeMember({ deviceId: 'gw-a', poolId: POOL_ID });
    expect(pool.removeMember).toHaveBeenCalledWith(POOL_ID, 'row-gw-a');

    const memberId = '1d7c6a1e-2b3c-4d5e-8f90-a1b2c3d4e5f6';
    await caller('admin').removeMember({ memberId, poolId: POOL_ID });
    expect(pool.removeMemberById).toHaveBeenCalledWith(POOL_ID, memberId);

    await expect(caller('admin').removeMember({ poolId: POOL_ID })).rejects.toThrow();
  });

  it('scopes a non-member of the requested workspace to their personal pools', async () => {
    const { AgentDevicePoolModel } = await import('@/database/models/agentDevicePool');
    pool.list.mockResolvedValue([]);

    await caller('outsider').list();

    expect(AgentDevicePoolModel).toHaveBeenCalledWith({}, 'user-1', undefined);
    expect(AgentDevicePoolModel).not.toHaveBeenCalledWith({}, 'user-1', 'ws-1');
  });

  it('lets a member read every pool status at once', async () => {
    listStatuses.mockResolvedValue({ [POOL_ID]: { devices: [] } });

    await expect(caller('member').listStatuses()).resolves.toEqual({ [POOL_ID]: { devices: [] } });
  });
});
