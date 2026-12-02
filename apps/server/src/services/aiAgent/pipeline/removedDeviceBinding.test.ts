import { beforeEach, describe, expect, it, vi } from 'vitest';

import { findRemovedDeviceIds } from './removedDeviceBinding';

const { gateway, queryPersonal, queryWorkspaceDevices } = vi.hoisted(() => ({
  gateway: { isConfigured: true, queryDeviceList: vi.fn() },
  queryPersonal: vi.fn(),
  queryWorkspaceDevices: vi.fn(),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    queryPersonal = queryPersonal;
    queryWorkspaceDevices = queryWorkspaceDevices;
  },
}));

vi.mock('@/server/services/deviceGateway', () => ({ deviceGateway: gateway }));

const deps = { db: {} as never, userId: 'user-1' };

describe('findRemovedDeviceIds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gateway.isConfigured = true;
    gateway.queryDeviceList.mockResolvedValue([]);
    queryPersonal.mockResolvedValue([]);
    queryWorkspaceDevices.mockResolvedValue([]);
  });

  it('reports a bound device with no row and no live connection', async () => {
    queryPersonal.mockResolvedValue([{ deviceId: 'laptop' }]);

    const removed = await findRemovedDeviceIds(deps, undefined, ['gone', 'laptop', null]);

    expect([...removed]).toEqual(['gone']);
  });

  it('keeps an offline device: its row is still registered', async () => {
    queryPersonal.mockResolvedValue([{ deviceId: 'laptop' }]);

    const removed = await findRemovedDeviceIds(deps, undefined, ['laptop']);

    expect(removed.size).toBe(0);
    // every candidate is registered, so presence is never asked for
    expect(gateway.queryDeviceList).not.toHaveBeenCalled();
  });

  it('keeps a live personal device that has yet to register', async () => {
    gateway.queryDeviceList.mockResolvedValue([{ deviceId: 'fresh' }]);

    const removed = await findRemovedDeviceIds(deps, undefined, ['fresh']);

    expect(removed.size).toBe(0);
    expect(gateway.queryDeviceList).toHaveBeenCalledWith('user-1');
  });

  it("counts the run's workspace devices, and only for a workspace run", async () => {
    queryWorkspaceDevices.mockResolvedValue([{ deviceId: 'build-box' }]);

    expect((await findRemovedDeviceIds(deps, 'ws-1', ['build-box'])).size).toBe(0);
    expect([...(await findRemovedDeviceIds(deps, undefined, ['build-box']))]).toEqual([
      'build-box',
    ]);
  });

  it('reads nothing when no device is bound or no gateway routes to one', async () => {
    expect((await findRemovedDeviceIds(deps, undefined, [undefined, null])).size).toBe(0);

    gateway.isConfigured = false;
    expect((await findRemovedDeviceIds(deps, undefined, ['gone'])).size).toBe(0);

    expect(queryPersonal).not.toHaveBeenCalled();
  });

  it('proves nothing when the registry cannot be read', async () => {
    queryPersonal.mockRejectedValue(new Error('db down'));

    expect((await findRemovedDeviceIds(deps, undefined, ['gone'])).size).toBe(0);
  });
});
