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
    cloudWorkspaceAuth: trpc.middleware(async (opts) => opts.next()),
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
vi.mock('@/server/services/agentQuota', () => ({
  AccountNotSignedInOnDeviceError: class extends Error {},
  AgentQuotaService: vi.fn(function () {
    return {};
  }),
}));

const pool = {
  create: vi.fn(),
  delete: vi.fn(),
  list: vi.fn(),
  listBindings: vi.fn(),
  removeMember: vi.fn(),
  reorderMembers: vi.fn(),
  setMember: vi.fn(),
  update: vi.fn(),
};
vi.mock('@/database/models/agentAccountPool', () => ({
  AgentAccountPoolModel: vi.fn(function () {
    return pool;
  }),
}));

const getStatus = vi.fn();
vi.mock('@/server/services/agentQuota/accountPool', () => ({
  AgentAccountPoolService: vi.fn(function () {
    return { getStatus };
  }),
}));

const runtimeFlags = vi.fn();
vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsFromRuntimeConfig: () => runtimeFlags(),
}));

const { agentQuotaRouter } = await import('../agentQuota');

const POOL_ID = '6f1c1a8e-5b0e-4b7a-9d55-2f0c3c0b2a11';
const ACCOUNT_ID = '0b9e7c55-7d0a-4f0e-8b2b-6a3f1f6c9e22';

// Pools are gated: every scope in these tests starts open, the gate test closes it.
const POOLS_ON = { account_pool: true, account_pool_workspaces: true };

const caller = (role?: string) =>
  agentQuotaRouter.createCaller({
    serverDB: {},
    userId: 'user-1',
    ...(role && { workspaceId: 'ws-1', workspaceRole: role }),
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
  runtimeFlags.mockResolvedValue(POOLS_ON);
});

describe('agentQuota account pools', () => {
  it('lets every member read pools and a pool status', async () => {
    pool.list.mockResolvedValue([{ id: POOL_ID }, { id: 'pool-unbound' }]);
    const bindings = { agents: [{ id: 'agt-1' }], hiddenCount: 1 };
    pool.listBindings.mockResolvedValue({ [POOL_ID]: bindings });
    getStatus.mockResolvedValue({ accounts: [] });

    await expect(caller('member').listPools()).resolves.toEqual([
      { bindings, id: POOL_ID },
      { bindings: { agents: [], hiddenCount: 0 }, id: 'pool-unbound' },
    ]);
    expect(pool.listBindings).toHaveBeenCalledWith([POOL_ID, 'pool-unbound']);
    await expect(caller('member').getPoolStatus({ poolId: POOL_ID })).resolves.toEqual({
      accounts: [],
    });
    expect(getStatus).toHaveBeenCalledWith(POOL_ID, { modelScope: undefined });

    getStatus.mockResolvedValue(null);
    await expect(caller('member').getPoolStatus({ poolId: POOL_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses every pool write to a workspace member', async () => {
    const member = caller('member');
    await expect(member.createPool({ name: 'Team' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(member.updatePool({ id: POOL_ID, name: 'x' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(member.deletePool({ id: POOL_ID })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      member.setPoolMember({ accountId: ACCOUNT_ID, poolId: POOL_ID }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      member.removePoolMember({ accountId: ACCOUNT_ID, poolId: POOL_ID }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(pool.create).not.toHaveBeenCalled();
    expect(pool.setMember).not.toHaveBeenCalled();
  });

  it('lets an admin manage a pool and its accounts', async () => {
    pool.create.mockResolvedValue({ id: POOL_ID });
    pool.update.mockResolvedValue({ id: POOL_ID, name: 'Renamed' });
    pool.delete.mockResolvedValue(true);
    pool.setMember.mockResolvedValue({ accountId: ACCOUNT_ID });
    const admin = caller('admin');

    await admin.createPool({ name: '  Team  ' });
    expect(pool.create).toHaveBeenCalledWith({ name: 'Team', provider: 'claude-code' });

    await admin.updatePool({ id: POOL_ID, name: 'Renamed' });
    expect(pool.update).toHaveBeenCalledWith(POOL_ID, { name: 'Renamed' });

    await admin.setPoolMember({ accountId: ACCOUNT_ID, paused: true, poolId: POOL_ID });
    expect(pool.setMember).toHaveBeenCalledWith(POOL_ID, ACCOUNT_ID, { paused: true });

    await admin.removePoolMember({ accountId: ACCOUNT_ID, poolId: POOL_ID });
    expect(pool.removeMember).toHaveBeenCalledWith(POOL_ID, ACCOUNT_ID);

    await admin.deletePool({ id: POOL_ID });
    expect(pool.delete).toHaveBeenCalledWith(POOL_ID);

    // the owner outranks an admin; personal scope has no role to check
    await caller('owner').createPool({ name: 'Owner pool' });
    await caller().createPool({ name: 'Mine' });
    expect(pool.create).toHaveBeenCalledTimes(3);
  });

  it('answers NOT_FOUND for a pool or account the model refuses', async () => {
    pool.update.mockResolvedValue(undefined);
    pool.delete.mockResolvedValue(false);
    pool.setMember.mockResolvedValue(undefined);
    const admin = caller('admin');

    await expect(admin.updatePool({ id: POOL_ID, name: 'x' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(admin.deletePool({ id: POOL_ID })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      admin.setPoolMember({ accountId: ACCOUNT_ID, poolId: POOL_ID }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('opens reordering only to the scopes the feature flags list', async () => {
    pool.reorderMembers.mockResolvedValue([{ accountId: ACCOUNT_ID, priority: 0 }]);
    const reorder = (c: ReturnType<typeof caller>) =>
      c.reorderPoolMembers({ accountIds: [ACCOUNT_ID], poolId: POOL_ID });

    await expect(caller('admin').getPoolFeatures()).resolves.toEqual({
      enabled: true,
      reorder: false,
    });
    await expect(reorder(caller('admin'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(pool.reorderMembers).not.toHaveBeenCalled();

    runtimeFlags.mockResolvedValue({
      ...POOLS_ON,
      account_pool_reorder: ['user-1'],
      account_pool_reorder_workspaces: ['ws-2'],
    });
    // Personal scope opens by user id; workspace ws-1 is not listed.
    await expect(caller().getPoolFeatures()).resolves.toEqual({ enabled: true, reorder: true });
    await expect(reorder(caller())).resolves.toHaveLength(1);
    await expect(reorder(caller('admin'))).rejects.toMatchObject({ code: 'FORBIDDEN' });

    runtimeFlags.mockResolvedValue({ ...POOLS_ON, account_pool_reorder_workspaces: ['ws-1'] });
    await expect(caller('member').getPoolFeatures()).resolves.toEqual({
      enabled: true,
      reorder: true,
    });
    await expect(reorder(caller('admin'))).resolves.toHaveLength(1);
    expect(pool.reorderMembers).toHaveBeenLastCalledWith(POOL_ID, [ACCOUNT_ID]);
    // Still an admin-only write.
    await expect(reorder(caller('member'))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('hides pools and refuses every call in a scope the account_pool flags leave closed', async () => {
    pool.list.mockResolvedValue([{ id: POOL_ID }]);

    // Unset: closed. Reorder alone never opens pools.
    for (const flags of [
      {},
      { account_pool_reorder: true, account_pool_reorder_workspaces: true },
    ]) {
      runtimeFlags.mockResolvedValue(flags);
      const admin = caller('admin');
      await expect(admin.getPoolFeatures()).resolves.toEqual({ enabled: false, reorder: false });
      await expect(admin.listPools()).resolves.toEqual([]);
      expect(pool.list).not.toHaveBeenCalled();
      await expect(admin.getPoolStatus({ poolId: POOL_ID })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(admin.createPool({ name: 'Team' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(
        admin.setPoolMember({ accountId: ACCOUNT_ID, poolId: POOL_ID }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(caller().createPool({ name: 'Mine' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    }
    expect(pool.create).not.toHaveBeenCalled();

    // Opening personal pools does not open the workspace's.
    runtimeFlags.mockResolvedValue({ account_pool: ['user-1'] });
    await expect(caller().getPoolFeatures()).resolves.toMatchObject({ enabled: true });
    await expect(caller('admin').getPoolFeatures()).resolves.toMatchObject({ enabled: false });
  });
});
