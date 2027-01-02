// @vitest-environment node
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OWN_DEVICE_LIMIT_REACHED } from './ownDeviceLimit';
import { workspaceRouter } from './workspace';

const mocks = vi.hoisted(() => ({
  assertNoCrossUserPrivateConflict: vi.fn(),
  countOwnDevices: vi.fn(),
  enrollWorkspace: vi.fn(),
  findByDeviceId: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  getOwnDeviceLimit: vi.fn(),
  hasFixedAgentBinding: vi.fn(),
  onVisibilityChanged: vi.fn(),
  overwriteSharedWorkspaceDevice: vi.fn(),
  registerWorkspaceDevice: vi.fn(),
  setWorkspaceDeviceVisibility: vi.fn(),
  transaction: vi.fn(),
  unenrollWorkspace: vi.fn(),
  updateWorkspaceDevice: vi.fn(),
}));

vi.mock('@/business/server/ownDeviceLimit', () => ({
  getOwnDeviceLimit: mocks.getOwnDeviceLimit,
}));
vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: { onVisibilityChanged: mocks.onVisibilityChanged },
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
        serverDB: { transaction: mocks.transaction },
      },
    }),
}));
vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signWorkspaceDeviceToken: vi.fn(async () => 'ws-token'),
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    assertNoCrossUserPrivateConflict = mocks.assertNoCrossUserPrivateConflict;
    countOwnDevices = mocks.countOwnDevices;
    findByDeviceId = mocks.findByDeviceId;
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
    hasFixedAgentBinding = mocks.hasFixedAgentBinding;
    overwriteSharedWorkspaceDevice = mocks.overwriteSharedWorkspaceDevice;
    registerWorkspaceDevice = mocks.registerWorkspaceDevice;
    setWorkspaceDeviceVisibility = mocks.setWorkspaceDeviceVisibility;
    updateWorkspaceDevice = mocks.updateWorkspaceDevice;
  },
  ManagedDeviceRegistrationConflictError: class extends Error {},
  WorkspaceDevicePrivateConflictError: class extends Error {},
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    enrollWorkspace: mocks.enrollWorkspace,
    queryDeviceList: vi.fn(),
    unenrollWorkspace: mocks.unenrollWorkspace,
  },
}));

const caller = () =>
  workspaceRouter.createCaller({
    userId: 'user-1',
    workspaceId: 'ws-1',
    workspaceRole: 'member',
  } as never);

const personalRow = {
  deviceId: 'personal-1',
  friendlyName: 'My Laptop',
  hostname: 'laptop.local',
  identitySource: 'machine-id',
  platform: 'darwin',
  userId: 'user-1',
  workspaceId: null,
};

describe('workspace own-device limit applies only to public collaborative devices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOwnDeviceLimit.mockResolvedValue(1);
    mocks.countOwnDevices.mockResolvedValue({ count: 1, registered: false });
    mocks.hasFixedAgentBinding.mockResolvedValue(false);
    mocks.assertNoCrossUserPrivateConflict.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ execute: vi.fn() }),
    );
    mocks.registerWorkspaceDevice.mockResolvedValue({
      deviceId: 'ws-dev-1',
      friendlyName: null,
      visibility: 'private',
    });
    mocks.overwriteSharedWorkspaceDevice.mockResolvedValue({
      deviceId: 'ws-dev-1',
      friendlyName: null,
      visibility: 'public',
    });
    mocks.setWorkspaceDeviceVisibility.mockResolvedValue({
      deviceId: 'ws-dev-1',
      userId: 'user-1',
      visibility: 'public',
    });
    mocks.findByDeviceId.mockResolvedValue(personalRow);
    mocks.findWorkspaceDeviceById.mockResolvedValue(undefined);
    mocks.enrollWorkspace.mockResolvedValue({
      identity: { deviceId: 'ws-dev-1', identitySource: 'machine-id' },
      success: true,
    });
    mocks.unenrollWorkspace.mockResolvedValue({ success: true });
  });

  describe('registerWorkspaceDevice', () => {
    it('allows private enrollments even when the workspace public limit is full', async () => {
      await caller().registerWorkspaceDevice({
        deviceId: 'ws-dev-1',
        identitySource: 'machine-id',
        visibility: 'private',
      });
      await caller().registerWorkspaceDevice({
        deviceId: 'ws-dev-2',
        identitySource: 'machine-id',
      });

      expect(mocks.countOwnDevices).not.toHaveBeenCalled();
      expect(mocks.registerWorkspaceDevice).toHaveBeenCalledTimes(2);
    });

    it('refuses a new public enrollment once the public limit is full', async () => {
      const error = await caller()
        .registerWorkspaceDevice({
          deviceId: 'ws-dev-1',
          identitySource: 'machine-id',
          visibility: 'public',
        })
        .catch((e) => e);

      expect(error).toMatchObject({
        cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, limit: 1, scope: 'workspace' } },
        code: 'FORBIDDEN',
      });
      expect(mocks.registerWorkspaceDevice).not.toHaveBeenCalled();
    });
  });

  describe('shareDeviceToWorkspace', () => {
    it('allows private shares without checking the workspace public limit', async () => {
      const result = await caller().shareDeviceToWorkspace({
        deviceId: 'personal-1',
        visibility: 'private',
      });

      expect(result).toEqual({ deviceId: 'ws-dev-1', success: true, visibility: 'private' });
      expect(mocks.countOwnDevices).not.toHaveBeenCalled();
    });

    it('refuses a public share before opening a gateway share connection when full', async () => {
      const error = await caller()
        .shareDeviceToWorkspace({
          deviceId: 'personal-1',
          visibility: 'public',
        })
        .catch((e) => e);

      expect(error).toMatchObject({
        cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, limit: 1, scope: 'workspace' } },
        code: 'FORBIDDEN',
      });
      // Only the identityOnly probe should have run; no real enrollWorkspace call.
      expect(mocks.enrollWorkspace).toHaveBeenCalledTimes(1);
      expect(mocks.enrollWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ identityOnly: true }),
      );
      expect(mocks.registerWorkspaceDevice).not.toHaveBeenCalled();
    });

    it('enforces the public limit under lock when overwriting an existing private row to public', async () => {
      mocks.findWorkspaceDeviceById.mockResolvedValue({
        deviceId: 'ws-dev-1',
        identitySource: 'machine-id',
        userId: 'user-1',
        visibility: 'private',
        workspaceId: 'ws-1',
      });
      // Pass the pre-check, then fail under the transaction lock (race condition).
      mocks.countOwnDevices
        .mockResolvedValueOnce({ count: 0, registered: false })
        .mockResolvedValueOnce({ count: 1, registered: false });

      const error = await caller()
        .shareDeviceToWorkspace({
          confirmOverwrite: true,
          deviceId: 'personal-1',
          visibility: 'public',
        })
        .catch((e) => e);

      expect(error).toMatchObject({
        cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, limit: 1, scope: 'workspace' } },
        code: 'FORBIDDEN',
      });
      expect(mocks.overwriteSharedWorkspaceDevice).not.toHaveBeenCalled();
    });
  });

  describe('setWorkspaceDeviceVisibility', () => {
    it('refuses publishing a private own device when the workspace public limit is full', async () => {
      mocks.findWorkspaceDeviceById.mockResolvedValue({
        deviceId: 'ws-dev-1',
        identitySource: 'machine-id',
        userId: 'user-1',
        visibility: 'private',
        workspaceId: 'ws-1',
      });

      const error = await caller()
        .setWorkspaceDeviceVisibility({ deviceId: 'ws-dev-1', visibility: 'public' })
        .catch((e) => e);

      expect(error).toMatchObject({
        cause: { data: { code: OWN_DEVICE_LIMIT_REACHED, limit: 1, scope: 'workspace' } },
        code: 'FORBIDDEN',
      });
      expect(mocks.setWorkspaceDeviceVisibility).not.toHaveBeenCalled();
    });

    it('publishes a private own device when a public slot is free', async () => {
      mocks.findWorkspaceDeviceById.mockResolvedValue({
        deviceId: 'ws-dev-1',
        identitySource: 'machine-id',
        userId: 'user-1',
        visibility: 'private',
        workspaceId: 'ws-1',
      });
      mocks.countOwnDevices.mockResolvedValue({ count: 0, registered: false });

      await expect(
        caller().setWorkspaceDeviceVisibility({ deviceId: 'ws-dev-1', visibility: 'public' }),
      ).resolves.toEqual({ success: true });
      expect(mocks.setWorkspaceDeviceVisibility).toHaveBeenCalledWith('ws-dev-1', 'public');
    });

    it('never applies the own-device limit to managed cloud devices or demotions to private', async () => {
      mocks.findWorkspaceDeviceById.mockResolvedValueOnce({
        deviceId: 'cloud-1',
        identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
        userId: 'user-1',
        visibility: 'private',
        workspaceId: 'ws-1',
      });
      await expect(
        caller().setWorkspaceDeviceVisibility({ deviceId: 'cloud-1', visibility: 'public' }),
      ).resolves.toEqual({ success: true });
      expect(mocks.countOwnDevices).not.toHaveBeenCalled();

      mocks.findWorkspaceDeviceById.mockResolvedValueOnce({
        deviceId: 'ws-dev-1',
        identitySource: 'machine-id',
        userId: 'user-1',
        visibility: 'public',
        workspaceId: 'ws-1',
      });
      await expect(
        caller().setWorkspaceDeviceVisibility({ deviceId: 'ws-dev-1', visibility: 'private' }),
      ).resolves.toEqual({ success: true });
      expect(mocks.countOwnDevices).not.toHaveBeenCalled();
    });
  });
});
