// @vitest-environment node
import { HIDDEN_BRAIN_DEVICE_ROLE, MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  deleteWorkspaceDevice: vi.fn(),
  findByIds: vi.fn(),
  findWorkspaceOtherPrivateDeviceById: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  isAvailable: vi.fn(),
  listStates: vi.fn(),
  onManagedDeviceRemoved: vi.fn(),
  queryDeviceList: vi.fn(),
  queryWorkspaceOtherPrivateDevices: vi.fn(),
  record: vi.fn(),
  unenrollWorkspace: vi.fn(),
}));

vi.mock('@/business/server/deviceOperationAudit', () => ({
  recordDeviceOperation: mocks.record,
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (fn: () => unknown) => fn(),
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: {
    isAvailable: mocks.isAvailable,
    listStates: mocks.listStates,
  },
  onManagedDeviceRemoved: mocks.onManagedDeviceRemoved,
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  const rank: Record<string, number> = { admin: 3, member: 2, owner: 4, viewer: 1 };
  return {
    requireWorkspaceRole: (minRole: string) =>
      mod.trpc.middleware(async (opts: any) => {
        const role = opts.ctx.workspaceRole as string | undefined;
        if (!role || (rank[role] ?? 0) < (rank[minRole] ?? 0)) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }
        return opts.next();
      }),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) => opts.next({ ctx: { ...opts.ctx, serverDB: {} } }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findWorkspaceOtherPrivateDeviceById = mocks.findWorkspaceOtherPrivateDeviceById;
    hasFixedAgentBinding = mocks.hasFixedAgentBinding;
    queryWorkspaceOtherPrivateDevices = mocks.queryWorkspaceOtherPrivateDevices;
  },
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/database/models/user', () => ({
  UserModel: { findByIds: mocks.findByIds },
}));
vi.mock('@/database/repositories/deviceDeletion', () => ({
  DeviceDeletionRepository: class {
    deleteWorkspaceDevice = mocks.deleteWorkspaceDevice;
  },
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: mocks.queryDeviceList,
    unenrollWorkspace: mocks.unenrollWorkspace,
  },
}));

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

const caller = (workspaceRole: string) =>
  workspaceRouter.createCaller({
    userId: 'admin-1',
    workspaceId: 'workspace-1',
    workspaceRole,
  } as never);

const privateOwnRow = {
  architecture: 'arm64',
  defaultCwd: '/Users/alice/secret-project',
  deviceId: 'secret-gateway-device-id-1',
  friendlyName: 'Alice Secret MacBook',
  hostname: 'alice-mbp.corp.local',
  id: UUID_1,
  identitySource: 'machine-id',
  lastSeenAt: new Date('2026-12-20T10:00:00.000Z'),
  metadata: { appVersion: '2.0.0' },
  platform: 'darwin',
  sharedFromDeviceId: 'personal-dev-1',
  userId: 'alice-1',
  visibility: 'private' as const,
  workingDirs: [{ path: '/Users/alice/secret-project' }],
  workspaceId: 'workspace-1',
};

const privateManagedRow = {
  ...privateOwnRow,
  deviceId: 'secret-managed-id-2',
  friendlyName: 'Bob Private Cloud',
  hostname: 'bob-cloud-host',
  id: UUID_2,
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  lastSeenAt: new Date('2026-12-24T10:00:00.000Z'),
  platform: 'linux',
  sharedFromDeviceId: null,
  userId: 'bob-1',
};

const hiddenBrainRow = {
  ...privateManagedRow,
  deviceId: 'hidden-brain-3',
  id: UUID_3,
  metadata: { role: HIDDEN_BRAIN_DEVICE_ROLE },
};

describe('workspace admin private device management', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasFixedAgentBinding.mockResolvedValue(false);
    mocks.unenrollWorkspace.mockResolvedValue({ success: true });
    mocks.queryDeviceList.mockResolvedValue([]);
    mocks.isAvailable.mockResolvedValue(true);
    mocks.listStates.mockResolvedValue({});
    mocks.findByIds.mockResolvedValue([]);
    mocks.queryWorkspaceOtherPrivateDevices.mockResolvedValue([]);
    mocks.findWorkspaceOtherPrivateDeviceById.mockResolvedValue(undefined);
    mocks.deleteWorkspaceDevice.mockResolvedValue([]);
  });

  describe('listWorkspacePrivateDevices', () => {
    it('returns redacted summaries without sensitive fields, hides brain nodes, and sorts online first', async () => {
      mocks.queryWorkspaceOtherPrivateDevices.mockResolvedValue([
        privateOwnRow,
        privateManagedRow,
        hiddenBrainRow,
      ]);
      mocks.findByIds.mockResolvedValue([
        { avatar: 'https://img/alice.png', fullName: 'Alice', id: 'alice-1', username: 'alice' },
      ]);
      mocks.queryDeviceList.mockResolvedValue([{ deviceId: privateOwnRow.deviceId }]);
      mocks.listStates.mockResolvedValue({ [privateManagedRow.deviceId]: 'suspended' });

      const result = await caller('admin').listWorkspacePrivateDevices();

      expect(result).toEqual([
        {
          enroller: {
            avatar: 'https://img/alice.png',
            fullName: 'Alice',
            userId: 'alice-1',
            username: 'alice',
          },
          id: UUID_1,
          isManaged: false,
          lastSeen: '2026-12-20T10:00:00.000Z',
          online: true,
          platform: 'darwin',
        },
        {
          enroller: {
            avatar: null,
            fullName: null,
            userId: 'bob-1',
            username: null,
          },
          id: UUID_2,
          isManaged: true,
          lastSeen: '2026-12-24T10:00:00.000Z',
          managedPhase: 'suspended',
          online: false,
          platform: 'linux',
        },
      ]);

      // Verify no sensitive fields ever leak across the wire.
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain('secret-gateway-device-id-1');
      expect(serialized).not.toContain('Alice Secret MacBook');
      expect(serialized).not.toContain('alice-mbp.corp.local');
      expect(serialized).not.toContain('/Users/alice/secret-project');
      expect(serialized).not.toContain('personal-dev-1');
      expect(serialized).not.toContain('hidden-brain-3');
    });

    it('returns early without querying users, gateway, or provider when empty', async () => {
      const result = await caller('owner').listWorkspacePrivateDevices();

      expect(result).toEqual([]);
      expect(mocks.findByIds).not.toHaveBeenCalled();
      expect(mocks.queryDeviceList).not.toHaveBeenCalled();
      expect(mocks.isAvailable).not.toHaveBeenCalled();
    });

    it.each(['member', 'viewer'])('rejects %s callers with FORBIDDEN', async (role) => {
      await expect(caller(role).listWorkspacePrivateDevices()).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    });
  });

  describe('removeWorkspacePrivateDevice', () => {
    it('unenrolls, deletes, and audits a self-hosted private device without leaking its name', async () => {
      mocks.findWorkspaceOtherPrivateDeviceById.mockResolvedValue(privateOwnRow);
      mocks.deleteWorkspaceDevice.mockResolvedValue([privateOwnRow]);

      await expect(caller('admin').removeWorkspacePrivateDevice({ id: UUID_1 })).resolves.toEqual({
        success: true,
      });

      expect(mocks.unenrollWorkspace).toHaveBeenCalledWith({
        deviceId: privateOwnRow.deviceId,
        userId: 'admin-1',
        workspaceId: 'workspace-1',
      });
      expect(mocks.deleteWorkspaceDevice).toHaveBeenCalledWith(privateOwnRow.deviceId);
      expect(mocks.onManagedDeviceRemoved).not.toHaveBeenCalled();
      expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
        deviceId: privateOwnRow.deviceId,
        input: {
          enrollerUserId: 'alice-1',
          id: UUID_1,
          managed: false,
          private: true,
        },
        operation: 'device.removeWorkspacePrivateDevice',
        userId: 'admin-1',
        workspaceId: 'workspace-1',
      });
    });

    it('refuses deletion when a live socket does not acknowledge unenroll', async () => {
      mocks.findWorkspaceOtherPrivateDeviceById.mockResolvedValue(privateOwnRow);
      mocks.unenrollWorkspace.mockResolvedValue({ error: 'unsupported', success: false });
      mocks.queryDeviceList.mockResolvedValue([{ deviceId: privateOwnRow.deviceId }]);

      await expect(
        caller('admin').removeWorkspacePrivateDevice({ id: UUID_1 }),
      ).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

      expect(mocks.deleteWorkspaceDevice).not.toHaveBeenCalled();
      expect(mocks.record).not.toHaveBeenCalled();
    });

    it('removes a managed cloud private device, skips unenroll, and reports removal', async () => {
      mocks.findWorkspaceOtherPrivateDeviceById.mockResolvedValue(privateManagedRow);
      mocks.deleteWorkspaceDevice.mockResolvedValue([privateManagedRow]);

      await expect(caller('owner').removeWorkspacePrivateDevice({ id: UUID_2 })).resolves.toEqual({
        success: true,
      });

      expect(mocks.unenrollWorkspace).not.toHaveBeenCalled();
      expect(mocks.deleteWorkspaceDevice).toHaveBeenCalledWith(privateManagedRow.deviceId);
      expect(mocks.onManagedDeviceRemoved).toHaveBeenCalledWith({
        deviceId: privateManagedRow.deviceId,
        userId: 'bob-1',
        workspaceId: 'workspace-1',
      });
      expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
        deviceId: privateManagedRow.deviceId,
        input: {
          enrollerUserId: 'bob-1',
          id: UUID_2,
          managed: true,
          private: true,
        },
        operation: 'device.removeWorkspacePrivateDevice',
        userId: 'admin-1',
        workspaceId: 'workspace-1',
      });
    });

    it('returns NOT_FOUND for missing rows or hidden brain devices', async () => {
      await expect(
        caller('admin').removeWorkspacePrivateDevice({ id: UUID_1 }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });

      mocks.findWorkspaceOtherPrivateDeviceById.mockResolvedValue(hiddenBrainRow);
      await expect(
        caller('admin').removeWorkspacePrivateDevice({ id: UUID_3 }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    it('rejects non-UUID ids with BAD_REQUEST', async () => {
      await expect(
        caller('admin').removeWorkspacePrivateDevice({ id: 'not-a-uuid' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    });

    it.each(['member', 'viewer'])('rejects %s callers with FORBIDDEN', async (role) => {
      await expect(caller(role).removeWorkspacePrivateDevice({ id: UUID_1 })).rejects.toMatchObject(
        { code: 'FORBIDDEN' },
      );
      expect(mocks.deleteWorkspaceDevice).not.toHaveBeenCalled();
    });
  });
});
