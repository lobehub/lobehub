// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  findWorkspaceDeviceById: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  onManagedDeviceVisibilityChanged: vi.fn(),
  setWorkspaceDeviceVisibility: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/business/server/managedDevice', () => ({
  onManagedDeviceRemoved: vi.fn(),
  onManagedDeviceVisibilityChanged: mocks.onManagedDeviceVisibilityChanged,
}));
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async () => {
  const mod = await vi.importActual<{ trpc: any }>('@/libs/trpc/lambda/init');
  return {
    requireWorkspaceRole: () => mod.trpc.middleware(async (opts: any) => opts.next()),
    wsCompatProcedure: mod.trpc.procedure,
    wsProcedure: mod.trpc.procedure,
  };
});
vi.mock('@/libs/trpc/lambda/middleware', () => ({
  serverDatabase: async (opts: any) =>
    opts.next({
      ctx: {
        ...opts.ctx,
        serverDB: {
          transaction: mocks.transaction,
        },
      },
    }),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    db: unknown;
    constructor(db: unknown) {
      this.db = db;
    }

    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
    hasFixedAgentBinding = mocks.hasFixedAgentBinding;
    setWorkspaceDeviceVisibility = (...args: unknown[]) =>
      mocks.setWorkspaceDeviceVisibility(this.db, ...args);
  },
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: vi.fn(),
    unenrollWorkspace: vi.fn(),
  },
}));

const txHandle = { kind: 'tx' };

const deviceRow = (
  identitySource: string,
  visibility: 'private' | 'public',
  userId = 'user-1',
) => ({
  deviceId: 'device-1',
  identitySource,
  userId,
  visibility,
  workspaceId: 'workspace-1',
});

const workspaceCaller = (userId = 'user-1') =>
  workspaceRouter.createCaller({
    userId,
    workspaceId: 'workspace-1',
    workspaceRole: 'owner',
  } as never);

describe('changing visibility of a workspace managed cloud device', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.hasFixedAgentBinding.mockResolvedValue(false);
    mocks.onManagedDeviceVisibilityChanged.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(txHandle),
    );
  });

  it('updates a managed device and notifies the deployment in the same transaction when publishing', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'private');
    const updated = { ...current, visibility: 'public' as const };
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue(updated);

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'public',
      }),
    ).resolves.toEqual({ success: true });

    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.setWorkspaceDeviceVisibility).toHaveBeenCalledExactlyOnceWith(
      txHandle,
      'device-1',
      'public',
    );
    expect(mocks.onManagedDeviceVisibilityChanged).toHaveBeenCalledExactlyOnceWith({
      db: txHandle,
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'public',
      workspaceId: 'workspace-1',
    });
  });

  it('updates a managed device and notifies the deployment in the same transaction when demoting to private', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'public');
    const updated = { ...current, visibility: 'private' as const };
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue(updated);

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'private',
      }),
    ).resolves.toEqual({ success: true });

    expect(mocks.hasFixedAgentBinding).toHaveBeenCalledWith('device-1');
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.setWorkspaceDeviceVisibility).toHaveBeenCalledExactlyOnceWith(
      txHandle,
      'device-1',
      'private',
    );
    expect(mocks.onManagedDeviceVisibilityChanged).toHaveBeenCalledExactlyOnceWith({
      db: txHandle,
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'private',
      workspaceId: 'workspace-1',
    });
  });

  it('propagates a hook failure so the transaction rolls back instead of drifting', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'private');
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue({
      ...current,
      visibility: 'public' as const,
    });
    mocks.onManagedDeviceVisibilityChanged.mockRejectedValue(new Error('sync failed'));

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'public',
      }),
    ).rejects.toThrow('sync failed');
  });

  it('skips the managed device hook for an ordinary connected workspace device', async () => {
    const current = deviceRow('machine-id', 'private');
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue({
      ...current,
      visibility: 'public' as const,
    });

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'public',
      }),
    ).resolves.toEqual({ success: true });

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.onManagedDeviceVisibilityChanged).not.toHaveBeenCalled();
  });

  it('does nothing when the managed device already has the requested visibility', async () => {
    mocks.findWorkspaceDeviceById.mockResolvedValue(
      deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'public'),
    );

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'public',
      }),
    ).resolves.toEqual({ success: true });

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.setWorkspaceDeviceVisibility).not.toHaveBeenCalled();
    expect(mocks.onManagedDeviceVisibilityChanged).not.toHaveBeenCalled();
  });
});
