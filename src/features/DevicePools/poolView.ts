import type {
  DeviceListItem,
  DevicePoolDeviceStatus,
  DevicePoolListItem,
  DevicePoolSkipReason,
} from '@lobechat/types';

/** How a pool device stands for the next run, as its row labels it. */
export type DevicePoolMemberState =
  | { kind: 'next' }
  | { kind: 'queued'; position: number }
  | { kind: 'skipped'; reason: DevicePoolSkipReason }
  /** The status read has not answered for this device yet. */
  | { kind: 'unknown' };

export const devicePoolMemberState = (status?: DevicePoolDeviceStatus): DevicePoolMemberState => {
  if (!status) return { kind: 'unknown' };
  if (status.skipReason) return { kind: 'skipped', reason: status.skipReason };
  if (status.rank === 0) return { kind: 'next' };
  if (status.rank !== undefined) return { kind: 'queued', position: status.rank + 1 };
  return { kind: 'unknown' };
};

/**
 * Devices an admin may add to `pool`: registered, not in it yet, and of the
 * pool's scope — a personal pool takes the caller's personal devices, a
 * workspace pool only the workspace's shared ones (a private device would
 * route teammates onto a machine they cannot see; the server refuses it too).
 */
export const addablePoolDevices = (
  devices: DeviceListItem[],
  pool: Pick<DevicePoolListItem, 'members' | 'workspaceId'>,
): DeviceListItem[] => {
  const inPool = new Set(pool.members.flatMap((m) => m.gatewayDeviceId ?? []));
  return devices.filter(
    (device) =>
      device.registered &&
      !inPool.has(device.deviceId) &&
      (pool.workspaceId
        ? device.scope === 'workspace' && device.visibility === 'public'
        : device.scope === 'personal'),
  );
};

/** The next free priority: after every member, so a new device joins at the end. */
export const nextPoolPriority = (pool: Pick<DevicePoolListItem, 'members'>): number =>
  pool.members.reduce((max, member) => Math.max(max, member.priority + 1), 0);

/**
 * The pool's member ids in priority order, as an admin drags them: lower
 * priority first, members sharing a priority in the order the list gave them.
 */
export const poolPriorityOrder = (pool: Pick<DevicePoolListItem, 'members'>): string[] =>
  pool.members
    .map((member, index) => ({ index, member }))
    .sort((a, b) => a.member.priority - b.member.priority || a.index - b.index)
    .map(({ member }) => member.id);

/**
 * The gateway device ids a reorder saves, for members dragged into
 * `memberIds`: a member whose device the caller cannot see has none and keeps
 * its place after the others.
 */
export const reorderDeviceIds = (
  pool: Pick<DevicePoolListItem, 'members'>,
  memberIds: string[],
): string[] => {
  const byId = new Map(pool.members.map((m) => [m.id, m.gatewayDeviceId]));
  return memberIds.flatMap((id) => byId.get(id) ?? []);
};

/** A device's display name, as the device list names it. */
export const deviceDisplayName = (
  device: Pick<DeviceListItem, 'deviceId' | 'friendlyName' | 'hostname'>,
) => device.friendlyName || device.hostname || device.deviceId;
