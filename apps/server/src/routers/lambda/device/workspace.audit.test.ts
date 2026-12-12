// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  deleteWorkspaceDevice: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  record: vi.fn(),
  updateWorkspaceDevice: vi.fn(),
}));

vi.mock('@/business/server/deviceOperationAudit', () => ({
  recordDeviceOperation: mocks.record,
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({
  afterUnscoped: (fn: () => unknown) => fn(),
}));
vi.mock('@/business/server/managedDevice', () => ({ onManagedDeviceRemoved: vi.fn() }));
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
  DeviceModel: class {
    deleteWorkspaceDevice = mocks.deleteWorkspaceDevice;
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
    hasFixedAgentBinding = mocks.hasFixedAgentBinding;
    updateWorkspaceDevice = mocks.updateWorkspaceDevice;
  },
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceList: vi.fn(), unenrollWorkspace: vi.fn() },
}));

const managedRow = {
  deviceId: 'device-1',
  friendlyName: 'SA1-8C16G',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  userId: 'enroller-1',
  visibility: 'public',
  workspaceId: 'workspace-1',
};

const caller = (workspaceRole: string) =>
  workspaceRouter.createCaller({
    userId: 'admin-1',
    workspaceId: 'workspace-1',
    workspaceRole,
  } as never);

describe('workspace device rename / remove by an admin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findWorkspaceDeviceById.mockResolvedValue(managedRow);
    mocks.hasFixedAgentBinding.mockResolvedValue(false);
    mocks.deleteWorkspaceDevice.mockResolvedValue([managedRow]);
  });

  it('lets an admin rename a public managed device and audits it', async () => {
    await caller('admin').updateWorkspaceDevice({
      deviceId: 'device-1',
      friendlyName: 'Build box',
    });

    expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
      deviceId: 'device-1',
      input: { deviceId: 'device-1', friendlyName: 'Build box', previousName: 'SA1-8C16G' },
      operation: 'device.renameWorkspaceDevice',
      userId: 'admin-1',
      workspaceId: 'workspace-1',
    });
  });

  it('does not audit an update that keeps the name', async () => {
    await caller('admin').updateWorkspaceDevice({
      deviceId: 'device-1',
      friendlyName: 'SA1-8C16G',
    });
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('lets an admin remove a public managed device and audits it', async () => {
    await caller('admin').removeWorkspaceDevice({ deviceId: 'device-1' });

    expect(mocks.record).toHaveBeenCalledExactlyOnceWith({
      deviceId: 'device-1',
      input: { deviceId: 'device-1', name: 'SA1-8C16G' },
      operation: 'device.removeWorkspaceDevice',
      userId: 'admin-1',
      workspaceId: 'workspace-1',
    });
  });

  it('rejects a member and records nothing', async () => {
    await expect(
      caller('member').updateWorkspaceDevice({ deviceId: 'device-1', friendlyName: 'x' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      caller('member').removeWorkspaceDevice({ deviceId: 'device-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it('rejects an admin on a non-managed device', async () => {
    mocks.findWorkspaceDeviceById.mockResolvedValue({
      ...managedRow,
      identitySource: 'machine-id',
    });
    await expect(
      caller('admin').removeWorkspaceDevice({ deviceId: 'device-1' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});
