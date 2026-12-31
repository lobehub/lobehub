// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  beforeVisibilityChange: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  onVisibilityChanged: vi.fn(),
  setWorkspaceDeviceVisibility: vi.fn(),
  transaction: vi.fn(),
}));

vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: {
    beforeVisibilityChange: mocks.beforeVisibilityChange,
    onVisibilityChanged: mocks.onVisibilityChanged,
  },
  onManagedDeviceRemoved: vi.fn(),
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
    mocks.beforeVisibilityChange.mockResolvedValue(undefined);
    mocks.hasFixedAgentBinding.mockResolvedValue(false);
    mocks.onVisibilityChanged.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
      callback(txHandle),
    );
  });

  it('syncs provider state before committing and notifies the deployment in the same transaction when publishing', async () => {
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

    expect(mocks.beforeVisibilityChange).toHaveBeenCalledExactlyOnceWith({
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'public',
      workspaceId: 'workspace-1',
    });
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.setWorkspaceDeviceVisibility).toHaveBeenCalledExactlyOnceWith(
      txHandle,
      'device-1',
      'public',
    );
    expect(mocks.onVisibilityChanged).toHaveBeenCalledExactlyOnceWith({
      db: txHandle,
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'public',
      workspaceId: 'workspace-1',
    });
  });

  it('allows making an unbound workspace managed cloud device private and syncs provider visibility before committing', async () => {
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
    expect(mocks.beforeVisibilityChange).toHaveBeenCalledExactlyOnceWith({
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'private',
      workspaceId: 'workspace-1',
    });
    expect(mocks.transaction).toHaveBeenCalledOnce();
    expect(mocks.setWorkspaceDeviceVisibility).toHaveBeenCalledExactlyOnceWith(
      txHandle,
      'device-1',
      'private',
    );
    expect(mocks.onVisibilityChanged).toHaveBeenCalledExactlyOnceWith({
      db: txHandle,
      deviceId: 'device-1',
      userId: 'user-1',
      visibility: 'private',
      workspaceId: 'workspace-1',
    });
  });

  it('fails closed without touching the database when beforeVisibilityChange rejects', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'public');
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.beforeVisibilityChange.mockRejectedValue(new Error('devices-api unavailable'));

    await expect(
      workspaceCaller().setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'private',
      }),
    ).rejects.toThrow('devices-api unavailable');

    expect(mocks.transaction).not.toHaveBeenCalled();
    expect(mocks.setWorkspaceDeviceVisibility).not.toHaveBeenCalled();
    expect(mocks.onVisibilityChanged).not.toHaveBeenCalled();
  });

  it('forbids even a workspace owner from publishing another member private cloud device', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'private', 'member-2');
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);

    await expect(
      workspaceCaller('owner-1').setWorkspaceDeviceVisibility({
        deviceId: 'device-1',
        visibility: 'public',
      }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('enrolling member'),
    });

    expect(mocks.beforeVisibilityChange).not.toHaveBeenCalled();
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('propagates a hook failure so the transaction rolls back instead of drifting', async () => {
    const current = deviceRow(MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, 'private');
    mocks.findWorkspaceDeviceById.mockResolvedValue(current);
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue({
      ...current,
      visibility: 'public' as const,
    });
    mocks.onVisibilityChanged.mockRejectedValue(new Error('sync failed'));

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
    expect(mocks.onVisibilityChanged).not.toHaveBeenCalled();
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
    expect(mocks.onVisibilityChanged).not.toHaveBeenCalled();
  });
});
