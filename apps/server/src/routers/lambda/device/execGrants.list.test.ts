// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { execGrantsRouter } from './execGrants';

vi.mock('@/business/server/deviceOperationAudit', () => ({ recordDeviceOperation: vi.fn() }));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {},
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));

/** One grant on each device: enrolled by member-b, public or private. */
const grantOn = (deviceId: string, enrollerUserId: string, visibility: 'private' | 'public') => ({
  device: { enrollerUserId, friendlyName: null, hostname: null, visibility },
  deviceId,
  id: `grant-${deviceId}`,
});

vi.mock('@/database/models/deviceExecGrant', () => ({
  DeviceExecGrantModel: class {
    async listActiveWithContext() {
      return [
        grantOn('public-of-b', 'member-b', 'public'),
        grantOn('private-of-b', 'member-b', 'private'),
        grantOn('public-of-c', 'member-c', 'public'),
      ];
    }
  },
  resolveExecCallerContext: async () => ({}),
}));

type Role = 'admin' | 'member' | 'owner' | 'viewer';

const list = (userId: string, role: Role, workspaceId: string | null = 'ws-1') =>
  execGrantsRouter
    .createCaller({ userId, workspaceId, workspaceRole: role } as never)
    .listManagedDeviceExecGrants();

const ids = async (p: Promise<{ deviceId: string }[]>) => (await p).map((g) => g.deviceId);

describe('device.listManagedDeviceExecGrants', () => {
  it('shows a member only the grants on devices they enrolled', async () => {
    expect(await ids(list('member-b', 'member'))).toEqual(['public-of-b', 'private-of-b']);
    expect(await ids(list('member-a', 'member'))).toEqual([]);
  });

  it('shows an admin the public devices, and an owner every device', async () => {
    expect(await ids(list('admin-1', 'admin'))).toEqual(['public-of-b', 'public-of-c']);
    expect(await ids(list('owner-1', 'owner'))).toHaveLength(3);
  });

  it('returns nothing outside a workspace', async () => {
    expect(await list('owner-1', 'owner', null)).toEqual([]);
  });
});
