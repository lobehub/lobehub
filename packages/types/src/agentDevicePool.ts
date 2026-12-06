import type { AccountPoolBindings } from './agentQuota';

/**
 * A device pool row (`agent_device_pools`): a named set of devices an agent can
 * be bound to instead of one device. Checked against the table in
 * `packages/database/src/schemas/agentDevicePoolRowTypes.check.ts`.
 */
export interface DevicePool {
  accessedAt: Date;
  createdAt: Date;
  description: string | null;
  id: string;
  name: string;
  updatedAt: Date;
  /** The member who created it; `null` once they deleted their account. */
  userId: string | null;
  workspaceId: string | null;
}

/** One device in a pool (`agent_device_pool_members`). */
export interface DevicePoolMember {
  accessedAt: Date;
  createdAt: Date;
  /** The device row (`devices.id`), not the gateway device id. */
  deviceId: string;
  id: string;
  /** A paused device stays listed but is never picked. */
  paused: boolean;
  poolId: string;
  /** Lower = preferred among the online devices of the pool. */
  priority: number;
  updatedAt: Date;
  userId: string | null;
  workspaceId: string | null;
}

export interface DevicePoolWithMembers extends DevicePool {
  members: DevicePoolMember[];
}

/** Who runs on a device pool: same shape as an account pool's bindings. */
export type DevicePoolBindings = AccountPoolBindings;

/** A pool member as the pool list shows it: the device it names, by gateway id. */
export interface DevicePoolMemberView extends DevicePoolMember {
  /**
   * Whether the scheduler can use the device at all. `false` when it was made
   * private (a workspace pool only runs on shared devices) or the caller can
   * no longer see it; the member stays listed so an admin can remove it.
   */
  available: boolean;
  /**
   * Gateway device id (`devices.device_id`), the id clients and dispatch use.
   * `null` for a device the caller cannot see.
   */
  gatewayDeviceId: string | null;
  name: string | null;
  platform: string | null;
}

/**
 * A pool row as the pool list returns it: its members the caller may dispatch
 * to, and the agents bound to it.
 */
export interface DevicePoolListItem extends DevicePool {
  bindings: DevicePoolBindings;
  members: DevicePoolMemberView[];
}

/**
 * Why a pool device cannot take the next run:
 * - `paused`: an admin paused it in the pool;
 * - `offline`: the device is not connected to the gateway;
 * - `no-login`: the agent is also bound to an account pool and no account of
 *   that pool with quota left is signed in on this device.
 */
export type DevicePoolSkipReason = 'no-login' | 'offline' | 'paused';

/** One device of a pool as the scheduler sees it, in the order it tries them. */
export interface DevicePoolDeviceStatus {
  /** Gateway device id (`devices.device_id`), the id dispatch addresses. */
  deviceId: string;
  name: string;
  online: boolean;
  paused: boolean;
  priority: number;
  /** 0 = the device the next run goes to; absent when it would be skipped. */
  rank?: number;
  /** Device runs currently in progress on the device. */
  runningCount: number;
  skipReason?: DevicePoolSkipReason;
}

export interface DevicePoolStatus {
  devices: DevicePoolDeviceStatus[];
  /** Gateway device id of the device the next run goes to. */
  next?: string;
}

/**
 * Why a device pool has no device for a run:
 * - `not-found`: the pool no longer exists or is outside the caller's scope;
 * - `empty`: the pool has no device the caller may dispatch to;
 * - `all-paused`: every device of the pool is paused;
 * - `offline`: no unpaused device of the pool is online;
 * - `no-login`: the agent is also bound to an account pool and no online pool
 *   device is signed in to one of its accounts with quota left;
 * - `device-not-in-pool`: the run asked for a device outside the pool, which
 *   limits the agent to its own devices;
 * - `error`: the pool could not be read.
 */
export type DevicePoolUnavailableReason =
  'all-paused' | 'device-not-in-pool' | 'empty' | 'error' | 'no-login' | 'not-found' | 'offline';

/** The run error a device pool without a device carries, for its card. */
export interface DevicePoolUnavailableErrorData {
  code: 'DEVICE_POOL_UNAVAILABLE';
  poolId: string;
  reason: DevicePoolUnavailableReason;
}
