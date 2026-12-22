// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeviceModel } from '@/database/models/device';

import { assertOwnDeviceSlot, OWN_DEVICE_LIMIT_REACHED } from './ownDeviceLimit';

const mocks = vi.hoisted(() => ({ getOwnDeviceLimit: vi.fn() }));

vi.mock('@/business/server/ownDeviceLimit', () => ({
  getOwnDeviceLimit: mocks.getOwnDeviceLimit,
}));

const countOwnDevices = vi.fn();
const model = { countOwnDevices } as unknown as DeviceModel;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('assertOwnDeviceSlot', () => {
  it('never counts when the deployment sets no limit', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(null);

    await expect(assertOwnDeviceSlot(model, 'd1', { userId: 'u1' })).resolves.toBeUndefined();
    expect(countOwnDevices).not.toHaveBeenCalled();
  });

  it('lets a new device in while the pool has room', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(2);
    countOwnDevices.mockResolvedValue({ count: 1, registered: false });

    await expect(assertOwnDeviceSlot(model, 'd2', { userId: 'u1' })).resolves.toBeUndefined();
    expect(countOwnDevices).toHaveBeenCalledWith('d2', undefined);
  });

  it('lets a device already in a full pool re-register', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(1);
    countOwnDevices.mockResolvedValue({ count: 3, registered: true });

    await expect(assertOwnDeviceSlot(model, 'd1', { userId: 'u1' })).resolves.toBeUndefined();
  });

  it('refuses a new personal device once the pool is full', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(1);
    countOwnDevices.mockResolvedValue({ count: 1, registered: false });

    const error = await assertOwnDeviceSlot(model, 'd2', { userId: 'u1' }).catch((e) => e);

    expect(error).toBeInstanceOf(TRPCError);
    expect(error.code).toBe('FORBIDDEN');
    expect(error.cause.data).toEqual({
      code: OWN_DEVICE_LIMIT_REACHED,
      count: 1,
      limit: 1,
      scope: 'personal',
    });
  });

  it('counts and reports the workspace pool for a workspace registration', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(5);
    countOwnDevices.mockResolvedValue({ count: 5, registered: false });

    const error = await assertOwnDeviceSlot(model, 'wd', {
      userId: 'u1',
      workspaceId: 'ws1',
    }).catch((e) => e);

    expect(mocks.getOwnDeviceLimit).toHaveBeenCalledWith({ userId: 'u1', workspaceId: 'ws1' });
    expect(countOwnDevices).toHaveBeenCalledWith('wd', 'ws1');
    expect(error.cause.data).toMatchObject({ limit: 5, scope: 'workspace' });
  });
});
