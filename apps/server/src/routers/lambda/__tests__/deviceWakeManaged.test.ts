// @vitest-environment node
import { HETERO_CALLER_SCOPES } from '@lobechat/const/apiKeyScope';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCallerFactory } from '@/libs/trpc/lambda';
import { trpc } from '@/libs/trpc/lambda/init';

import { deviceRouter } from '../device';

const mocks = vi.hoisted(() => ({
  findWorkspaceDeviceById: vi.fn(),
  requestManagedDeviceWake: vi.fn(),
}));

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn() }));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findWorkspaceDeviceById = mocks.findWorkspaceDeviceById;
  },
}));
vi.mock('@/server/services/deviceGateway/managedDeviceWake', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestManagedDeviceWake: mocks.requestManagedDeviceWake,
}));

const personalCaller = () => deviceRouter.createCaller({ userId: 'user-1' } as never);
const workspaceCaller = (userId: string, workspaceRole: 'member' | 'viewer') =>
  deviceRouter.createCaller({ userId, workspaceId: 'workspace', workspaceRole } as never);

/**
 * Mounted under `device` so the scope guard sees the real `device.*` path, with
 * the scopes an agent run's own token holds.
 */
const agentRunCaller = (ctx: Record<string, unknown>) =>
  createCallerFactory(trpc.router({ device: deviceRouter }))({
    apiKeyScopes: [...HETERO_CALLER_SCOPES],
    ...ctx,
  } as never).device;

describe('device.wakeManagedDevice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requestManagedDeviceWake.mockResolvedValue('accepted');
    mocks.findWorkspaceDeviceById.mockResolvedValue({
      deviceId: 'managed-a',
      userId: 'enroller',
      visibility: 'public',
    });
  });

  it('asks the provider to wake a personal managed device', async () => {
    await expect(personalCaller().wakeManagedDevice({ deviceId: 'managed-a' })).resolves.toEqual({
      success: true,
    });
    expect(mocks.requestManagedDeviceWake).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', workspaceId: undefined }),
      'managed-a',
    );
  });

  it('wakes a public workspace device for any member', async () => {
    await expect(
      workspaceCaller('member', 'member').wakeManagedDevice({ deviceId: 'managed-a' }),
    ).resolves.toEqual({ success: true });
    expect(mocks.requestManagedDeviceWake).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'member', workspaceId: 'workspace' }),
      'managed-a',
    );
  });

  it('refuses a workspace viewer', async () => {
    await expect(
      workspaceCaller('viewer', 'viewer').wakeManagedDevice({ deviceId: 'managed-a' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.requestManagedDeviceWake).not.toHaveBeenCalled();
  });

  describe("with an agent run's token", () => {
    it("wakes the run's user's own cloud device", async () => {
      await expect(
        agentRunCaller({ userId: 'user-1' }).wakeManagedDevice({ deviceId: 'managed-a' }),
      ).resolves.toEqual({ success: true });
      expect(mocks.requestManagedDeviceWake).toHaveBeenCalledWith(
        expect.objectContaining({ userId: 'user-1', workspaceId: undefined }),
        'managed-a',
      );
    });

    it('still refuses a workspace device the user cannot operate', async () => {
      await expect(
        agentRunCaller({
          userId: 'viewer',
          workspaceId: 'workspace',
          workspaceRole: 'viewer',
        }).wakeManagedDevice({ deviceId: 'managed-a' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('viewers') });
      expect(mocks.requestManagedDeviceWake).not.toHaveBeenCalled();
    });

    it('cannot make any other device write', async () => {
      await expect(
        agentRunCaller({ userId: 'user-1' }).updateDevice({ deviceId: 'managed-a' } as never),
      ).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: expect.stringContaining("cannot access 'device.updateDevice'"),
      });
    });
  });

  it('answers NOT_FOUND for a device that is not a managed cloud device', async () => {
    mocks.requestManagedDeviceWake.mockResolvedValue('not-managed');

    await expect(
      personalCaller().wakeManagedDevice({ deviceId: 'desktop-a' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([
    ['funds', 'MANAGED_DEVICE_FUNDS_EXHAUSTED'],
    ['quota', 'MANAGED_DEVICE_QUOTA_EXCEEDED'],
  ] as const)('answers a %s refusal with its own code', async (reason, message) => {
    mocks.requestManagedDeviceWake.mockRejectedValue(
      Object.assign(new Error('refused'), { wakeRefusal: reason }),
    );

    await expect(
      personalCaller().wakeManagedDevice({ deviceId: 'managed-a' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN', message });
  });

  it('answers INTERNAL_SERVER_ERROR (not 502) when the provider fails to wake the device', async () => {
    mocks.requestManagedDeviceWake.mockRejectedValue(new Error('limit reached'));

    await expect(
      personalCaller().wakeManagedDevice({ deviceId: 'managed-a' }),
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });
});
