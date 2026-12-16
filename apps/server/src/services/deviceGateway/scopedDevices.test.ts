import type { LobeChatDatabase } from '@lobechat/database';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getDisplayInfoByIds: vi.fn(),
  markSeen: vi.fn(),
  queryDeviceList: vi.fn(),
  queryPersonal: vi.fn(),
  queryWorkspaceDevices: vi.fn(),
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      markSeen: mocks.markSeen,
      queryPersonal: mocks.queryPersonal,
      queryWorkspaceDevices: mocks.queryWorkspaceDevices,
    };
  }),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: { getDisplayInfoByIds: mocks.getDisplayInfoByIds },
}));

vi.mock('./index', () => ({
  deviceGateway: { queryDeviceList: mocks.queryDeviceList },
}));

const { getScopedOnlineDevices } = await import('./scopedDevices');

const serverDB = {} as unknown as LobeChatDatabase;
const row = (deviceId: string, userId = 'user-1') => ({
  deviceId,
  userId,
  id: `row-${deviceId}`,
  friendlyName: null,
  hostname: `${deviceId}-db`,
  lastSeenAt: new Date('2026-09-09T00:00:00.000Z'),
  platform: 'darwin',
});
const live = (deviceId: string) => ({
  channels: [
    { channel: 'desktop', connectedAt: '2026-09-09T01:00:00.000Z', connectionId: 'conn-1' },
  ],
  deviceId,
  hostname: `${deviceId}-live`,
  lastSeen: '2026-09-09T01:00:00.000Z',
  online: true,
  platform: 'darwin',
});

describe('getScopedOnlineDevices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryPersonal.mockResolvedValue([]);
    mocks.queryWorkspaceDevices.mockResolvedValue([]);
    mocks.queryDeviceList.mockResolvedValue([]);
    mocks.getDisplayInfoByIds.mockResolvedValue([]);
  });

  /**
   * @example "Switch to my computer" must not land on a colleague's public device.
   */
  it('marks which workspace devices belong to the caller and names the other owners', async () => {
    // ROOT CAUSE:
    //
    // The model-facing list only said `scope="workspace"`, which covers both the
    // caller's own shared machine and a colleague's public one. Asked to use
    // "my computer", an agent picked a colleague's machine and guessed paths.
    //
    // Before: no ownership on workspace rows.
    // After: `ownedByCaller` on every row, `ownerName` on the other members' rows.
    mocks.queryWorkspaceDevices.mockResolvedValue([row('mine'), row('theirs', 'user-2')]);
    mocks.getDisplayInfoByIds.mockResolvedValue([
      { avatar: null, fullName: 'TJ', id: 'user-2', username: 'tj' },
    ]);

    const devices = await getScopedOnlineDevices(serverDB, 'user-1', 'ws-1');

    expect(mocks.getDisplayInfoByIds).toHaveBeenCalledWith(serverDB, ['user-2']);
    const byId = new Map(devices.map((d) => [d.deviceId, d]));
    expect(byId.get('mine')).toMatchObject({ ownedByCaller: true });
    expect(byId.get('mine')).not.toHaveProperty('ownerName');
    expect(byId.get('theirs')).toMatchObject({ ownedByCaller: false, ownerName: 'TJ' });
  });

  it('keeps ownership when the owner name lookup fails', async () => {
    mocks.queryWorkspaceDevices.mockResolvedValue([row('theirs', 'user-2')]);
    mocks.getDisplayInfoByIds.mockRejectedValue(new Error('db down'));

    const [device] = await getScopedOnlineDevices(serverDB, 'user-1', 'ws-1');

    expect(device).toMatchObject({ ownedByCaller: false, ownerName: null });
  });

  it("treats personal devices, including gateway-only ones, as the caller's own", async () => {
    mocks.queryPersonal.mockResolvedValue([row('registered')]);
    mocks.queryDeviceList.mockResolvedValue([live('registered'), live('transient')]);

    const devices = await getScopedOnlineDevices(serverDB, 'user-1');

    expect(devices.map((d) => d.ownedByCaller)).toEqual([true, true]);
    expect(mocks.getDisplayInfoByIds).not.toHaveBeenCalled();
  });

  it('records registered devices the gateway reports online as seen', async () => {
    // Before: lastSeenAt kept the registration time while a session stayed open,
    // so a device that dropped a minute ago read "last connected 2 months ago".
    mocks.queryPersonal.mockResolvedValue([row('online'), row('offline')]);
    mocks.queryDeviceList.mockResolvedValue([live('online')]);

    await getScopedOnlineDevices(serverDB, 'user-1');

    expect(mocks.markSeen).toHaveBeenCalledTimes(1);
    expect(mocks.markSeen).toHaveBeenCalledWith(['row-online'], expect.any(Date), expect.any(Date));
  });

  /**
   * @example A stale workspace socket cannot recreate a device after Unshare removed its row.
   */
  it('keeps registered workspace rows and excludes gateway-only workspace devices', async () => {
    // ROOT CAUSE:
    //
    // Workspace presence used to be authoritative even without a registry row.
    // A process that missed Unshare therefore resurfaced as an executable ghost.
    //
    // Before: registered rows plus every Gateway-only workspace device.
    // After: workspace rows are authoritative; Gateway only supplies liveness.
    mocks.queryWorkspaceDevices.mockResolvedValue([
      row('registered-online'),
      row('registered-offline'),
    ]);
    mocks.queryDeviceList.mockResolvedValue([live('registered-online'), live('gateway-ghost')]);

    const result = await getScopedOnlineDevices(serverDB, 'user-1', 'workspace-1');

    expect(result.map((device) => device.deviceId)).toEqual([
      'registered-online',
      'registered-offline',
    ]);
    expect(result[0]).toMatchObject({ online: true, scope: 'workspace' });
    expect(result[1]).toMatchObject({ online: false, scope: 'workspace' });
  });

  it('marks managed cloud devices so the device tool treats them as always online', async () => {
    mocks.queryPersonal.mockResolvedValue([
      { ...row('cloud-asleep'), identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE },
      { ...row('desktop'), identitySource: 'machine-id' },
    ]);

    const result = await getScopedOnlineDevices(serverDB, 'user-1');

    // `online` stays the live presence routing reads.
    expect(result.find((d) => d.deviceId === 'cloud-asleep')).toMatchObject({
      managed: true,
      online: false,
    });
    expect(result.find((d) => d.deviceId === 'desktop')).not.toHaveProperty('managed');
  });

  /**
   * @example A workspace registry outage cannot turn an unverified socket into an authorized device.
   */
  it('fails closed when workspace registry lookup fails', async () => {
    mocks.queryWorkspaceDevices.mockRejectedValue(new Error('database unavailable'));
    mocks.queryDeviceList.mockResolvedValue([live('gateway-only')]);

    const result = await getScopedOnlineDevices(serverDB, 'user-1', 'workspace-1');

    expect(result).toEqual([]);
  });

  /**
   * @example Personal auto-registration remains backward compatible during its short race window.
   */
  it('retains gateway-only personal devices as transient entries', async () => {
    mocks.queryDeviceList.mockResolvedValue([live('personal-transient')]);

    const result = await getScopedOnlineDevices(serverDB, 'user-1');

    expect(result).toEqual([
      expect.objectContaining({
        deviceId: 'personal-transient',
        online: true,
        scope: 'personal',
      }),
    ]);
  });
});
