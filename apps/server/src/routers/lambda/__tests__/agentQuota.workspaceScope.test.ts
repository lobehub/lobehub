// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

/**
 * Stands in for Cloud's workspace check: a member keeps the workspace (with a
 * role), anyone else is moved to personal scope.
 */
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const roles: Record<string, Record<string, string>> = {
    'ws-1': { 'user-admin': 'admin', 'user-1': 'member', 'user-2': 'member' },
  };
  const cloudWorkspaceAuth = trpc.middleware(({ ctx, next }) => {
    const { userId, workspaceId } = ctx as { userId: string; workspaceId?: string | null };
    const role = workspaceId ? roles[workspaceId]?.[userId] : undefined;
    return next({
      ctx: role ? { workspaceId, workspaceRole: role } : { workspaceId: undefined },
    });
  });
  return { cloudWorkspaceAuth, wsCompatProcedure: trpc.procedure.use(cloudWorkspaceAuth) };
});

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { codexQuota: vi.fn(async () => null), kimiCodeQuota: vi.fn(async () => null) },
}));

const scopes = vi.hoisted(() => ({ account: [] as (string | undefined)[] }));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn(function () {
    return { findByDeviceId: vi.fn(), findWorkspaceDeviceById: vi.fn() };
  }),
}));

/** `acc-own` was added by user-1, `acc-teammate` by user-2; both are shared in ws-1. */
const accounts: Record<string, { id: string; userId: string }> = {
  'acc-own': { id: 'acc-own', userId: 'user-1' },
  'acc-teammate': { id: 'acc-teammate', userId: 'user-2' },
};
const deleteAccount = vi.fn(async () => undefined);
const list = vi.fn(async () => []);
vi.mock('@/database/models/agentQuota', () => ({
  AgentAccountBindingModel: vi.fn(function () {
    return {};
  }),
  AgentProviderAccountModel: vi.fn(function (_db: unknown, _userId: string, workspaceId?: string) {
    scopes.account.push(workspaceId);
    return {
      delete: deleteAccount,
      // Workspace accounts exist only in the workspace's scope, never in anyone's personal one.
      findById: vi.fn(async (id: string) =>
        workspaceId === 'ws-1' ? (accounts[id] ?? null) : null,
      ),
      list,
    };
  }),
  AgentQuotaWindowModel: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/server/services/agentQuota', () => ({
  AccountNotSignedInOnDeviceError: class extends Error {},
  AgentQuotaService: vi.fn(function () {
    return {};
  }),
}));

const availabilityScopes = vi.hoisted(() => [] as (string | undefined)[]);
vi.mock('@/server/services/agentAvailability', () => ({
  AgentAvailabilityService: vi.fn(function (_db: unknown, _userId: string, workspaceId?: string) {
    availabilityScopes.push(workspaceId);
    return { getAvailability: vi.fn(async () => ({})) };
  }),
}));

const { agentQuotaRouter } = await import('../agentQuota');
const { agentAvailabilityRouter } = await import('../agentAvailability');

const ctxOf = (userId: string, workspaceId: string) =>
  ({ serverDB: {}, userId, workspaceId }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  scopes.account.length = 0;
  availabilityScopes.length = 0;
});

describe('agentQuota workspace scope', () => {
  it('reads a workspace only for its members', async () => {
    await agentQuotaRouter.createCaller(ctxOf('user-1', 'ws-1')).listAccounts();
    expect(scopes.account).toEqual(['ws-1']);
  });

  it('keeps someone outside the workspace in their personal scope', async () => {
    const caller = agentQuotaRouter.createCaller(ctxOf('outsider', 'ws-1'));
    await caller.listAccounts();
    await expect(caller.deleteAccount({ id: 'acc-teammate' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await caller.refreshCodexQuota({ deviceId: 'gateway-a' });
    expect(scopes.account).toEqual([undefined, undefined, undefined]);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('lets a member remove an account they added', async () => {
    await agentQuotaRouter.createCaller(ctxOf('user-1', 'ws-1')).deleteAccount({ id: 'acc-own' });
    expect(deleteAccount).toHaveBeenCalledWith('acc-own');
  });

  it("refuses a member removing a teammate's account", async () => {
    await expect(
      agentQuotaRouter.createCaller(ctxOf('user-1', 'ws-1')).deleteAccount({ id: 'acc-teammate' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it("lets a workspace admin remove a member's account", async () => {
    await agentQuotaRouter
      .createCaller(ctxOf('user-admin', 'ws-1'))
      .deleteAccount({ id: 'acc-teammate' });
    expect(deleteAccount).toHaveBeenCalledWith('acc-teammate');
  });

  it('reports an account the caller cannot see as missing', async () => {
    await expect(
      agentQuotaRouter.createCaller(ctxOf('user-1', 'ws-1')).deleteAccount({ id: 'acc-none' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(deleteAccount).not.toHaveBeenCalled();
  });
});

describe('agentAvailability workspace scope', () => {
  it('reads a workspace only for its members', async () => {
    await agentAvailabilityRouter.createCaller(ctxOf('user-1', 'ws-1')).getAvailability({
      agentIds: ['agt-1'],
    });
    await agentAvailabilityRouter.createCaller(ctxOf('outsider', 'ws-1')).getAvailability({
      agentIds: ['agt-1'],
    });
    expect(availabilityScopes).toEqual(['ws-1', undefined]);
  });
});
