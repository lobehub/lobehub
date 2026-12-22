// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeviceModel } from '@/database/models/device';

import { assertOwnDeviceSlot, OWN_DEVICE_LIMIT_REACHED, withOwnDeviceSlot } from './ownDeviceLimit';

const mocks = vi.hoisted(() => ({
  countOwnDevices: vi.fn(),
  getOwnDeviceLimit: vi.fn(),
  modelDbs: [] as unknown[],
}));

vi.mock('@/business/server/ownDeviceLimit', () => ({
  getOwnDeviceLimit: mocks.getOwnDeviceLimit,
}));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    countOwnDevices = mocks.countOwnDevices;
    db: unknown;
    constructor(db: unknown) {
      this.db = db;
      mocks.modelDbs.push(db);
    }
  },
}));

const countOwnDevices = mocks.countOwnDevices;
const model = { countOwnDevices } as unknown as DeviceModel;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.modelDbs.length = 0;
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

describe('withOwnDeviceSlot', () => {
  const tx = { execute: vi.fn() };
  const db = { transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(tx)) };

  it('writes outside any transaction when no limit applies', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(null);
    const write = vi.fn(async () => 'row');

    await expect(withOwnDeviceSlot(db as never, 'd1', { userId: 'u1' }, write)).resolves.toBe(
      'row',
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(mocks.modelDbs).toEqual([db]);
  });

  it('counts and writes in one transaction under the pool lock', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(2);
    countOwnDevices.mockResolvedValue({ count: 1, registered: false });
    const write = vi.fn(async (m: { db: unknown }) => m.db);

    await expect(
      withOwnDeviceSlot(db as never, 'd2', { userId: 'u1', workspaceId: 'ws1' }, write as never),
    ).resolves.toBe(tx);
    expect(tx.execute).toHaveBeenCalledTimes(1);
    expect(mocks.modelDbs).toEqual([tx]);
    expect(countOwnDevices).toHaveBeenCalledWith('d2', 'ws1');
  });

  it('never writes once the pool is full', async () => {
    mocks.getOwnDeviceLimit.mockResolvedValue(1);
    countOwnDevices.mockResolvedValue({ count: 1, registered: false });
    const write = vi.fn();

    await expect(withOwnDeviceSlot(db as never, 'd2', { userId: 'u1' }, write)).rejects.toThrow(
      TRPCError,
    );
    expect(write).not.toHaveBeenCalled();
  });
});
