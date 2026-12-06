import type {
  DevicePoolDeviceStatus,
  DevicePoolStatus,
  DevicePoolUnavailableReason,
  DevicePoolWithMembers,
} from '@lobechat/types';
import debug from 'debug';

import { AgentDevicePoolModel } from '@/database/models/agentDevicePool';
import { DeviceModel } from '@/database/models/device';
import type { LobeChatDatabase } from '@/database/type';
import { deviceGateway } from '@/server/services/deviceGateway';

const log = debug('lobe-server:agent-device-pool');

export type DevicePoolScheduleResult =
  | { deviceId: string; ok: true; poolId: string }
  | {
      ok: false;
      poolId: string;
      reason: DevicePoolUnavailableReason;
      /**
       * Gateway ids of the pool's offline, unpaused devices in pool order, so
       * the caller can wake a managed cloud device among them.
       */
      offlineDeviceIds?: string[];
    };

export interface DevicePoolScheduleOptions {
  /**
   * Gateway id of the device the conversation already runs on. While it is an
   * online, unpaused pool member the run stays there: its working directory
   * and CLI session only exist on that machine.
   */
  preferDeviceId?: string;
}

/**
 * Schedules runs of agents bound to a device pool: the online, unpaused pool
 * device the conversation already runs on, else the lowest priority number,
 * then the fewest runs in progress. Online state is the device gateway's live
 * view, never stored on the membership.
 *
 * Only devices the caller may dispatch to count: the workspace's visible
 * devices in a workspace, the caller's own personal devices in personal scope.
 */
export class AgentDevicePoolService {
  private devices: DeviceModel;
  private pools: AgentDevicePoolModel;
  private userId: string;
  private workspaceId?: string;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.userId = userId;
    this.workspaceId = workspaceId;
    this.devices = new DeviceModel(db, userId, workspaceId);
    this.pools = new AgentDevicePoolModel(db, userId, workspaceId);
  }

  /** Pick the device for the next run of an agent bound to `poolId`. */
  schedule = async (
    poolId: string,
    options: DevicePoolScheduleOptions = {},
  ): Promise<DevicePoolScheduleResult> => {
    const status = await this.getStatus(poolId, options);
    if (!status) return { ok: false, poolId, reason: 'not-found' };
    if (status.next) return { deviceId: status.next, ok: true, poolId };
    return devicePoolFailureOf(poolId, status);
  };

  /**
   * Every device of the pool in the order the scheduler tries them: runnable
   * devices first (`rank` 0 is the next run's), then skipped ones with why.
   * `null` when the pool is outside the caller's scope. A member device the
   * caller can no longer dispatch to (deleted, or made private by its owner)
   * is left out.
   */
  getStatus = async (
    poolId: string,
    options: DevicePoolScheduleOptions = {},
  ): Promise<DevicePoolStatus | null> => {
    const pool = await this.pools.findById(poolId);
    if (!pool) return null;
    if (pool.members.length === 0) return { devices: [] };
    const [view] = await this.readPools([pool]);
    return statusOf(view, options);
  };

  /**
   * Gateway ids of the devices an agent bound to `poolId` may operate: the
   * pool's usable members, online or not. `null` when the pool is outside the
   * caller's scope, so nothing is allowed.
   */
  memberDeviceIds = async (poolId: string): Promise<Set<string> | null> => {
    const status = await this.getStatus(poolId);
    return status ? new Set(status.devices.map((d) => d.deviceId)) : null;
  };

  /**
   * The status of every pool of the scope, keyed by pool id, for a view that
   * shows them all: one device read, one gateway read and one running count
   * however many pools there are.
   */
  listStatuses = async (): Promise<Record<string, DevicePoolStatus>> => {
    const pools = await this.pools.list();
    const views = await this.readPools(pools);
    return Object.fromEntries(views.map((view) => [view.poolId, statusOf(view)]));
  };

  /** Each pool's usable members with their device, presence and load, read once for all. */
  private readPools = async (pools: DevicePoolWithMembers[]): Promise<PoolView[]> => {
    if (pools.every((pool) => pool.members.length === 0))
      return pools.map((pool) => ({ members: [], poolId: pool.id }));
    const [rows, online] = await Promise.all([
      this.workspaceId ? this.devices.queryWorkspaceDevices() : this.devices.queryPersonal(),
      this.onlineDeviceIds(),
    ]);
    const deviceByRowId = new Map(rows.map((row) => [row.id, row]));
    const usable = pools.map((pool) => ({
      members: pool.members.flatMap((member) => {
        const device = deviceByRowId.get(member.deviceId);
        // A workspace pool only runs on devices every member may use.
        if (!device || (this.workspaceId && device.visibility !== 'public')) return [];
        return [{ device, member }];
      }),
      poolId: pool.id,
    }));
    const running = await this.pools.countRunningByDevice([
      ...new Set(usable.flatMap((pool) => pool.members.map((m) => m.device.deviceId))),
    ]);
    return usable.map(({ members, poolId }) => ({
      members: members.map(({ device, member }): DevicePoolDeviceStatus => {
        const isOnline = online.has(device.deviceId);
        return {
          deviceId: device.deviceId,
          name: device.friendlyName || device.hostname || device.deviceId,
          online: isOnline,
          paused: member.paused,
          priority: member.priority,
          runningCount: running.get(device.deviceId) ?? 0,
          ...(member.paused
            ? { skipReason: 'paused' as const }
            : !isOnline && { skipReason: 'offline' as const }),
        };
      }),
      poolId,
    }));
  };

  private onlineDeviceIds = async (): Promise<Set<string>> =>
    deviceGateway
      .queryDeviceList(this.userId, this.workspaceId)
      .then((list) => new Set(list.map((d) => d.deviceId)))
      .catch((error) => {
        // Every device then reads offline, which is what the run will see too.
        log('device pool: device gateway list failed: %O', error);
        return new Set<string>();
      });
}

interface PoolView {
  /** Usable members in pool order (priority, then insertion). */
  members: DevicePoolDeviceStatus[];
  poolId: string;
}

/** A pool's devices in scheduling order: runnable ones ranked, then skipped ones. */
const statusOf = (view: PoolView, options: DevicePoolScheduleOptions = {}): DevicePoolStatus => {
  // The sort is stable, so equal devices keep pool order.
  const preferred = (d: DevicePoolDeviceStatus) =>
    options.preferDeviceId && d.deviceId === options.preferDeviceId ? 0 : 1;
  const runnable = view.members
    .filter((d) => !d.skipReason)
    .sort(
      (a, b) =>
        preferred(a) - preferred(b) || a.priority - b.priority || a.runningCount - b.runningCount,
    )
    .map((d, rank) => ({ ...d, rank }));
  const skipped = view.members.filter((d) => d.skipReason);
  return {
    devices: [...runnable, ...skipped],
    ...(runnable[0] && { next: runnable[0].deviceId }),
  };
};

/** Why a pool with no runnable device has none, and which devices could be woken. */
export const devicePoolFailureOf = (
  poolId: string,
  status: DevicePoolStatus,
): Extract<DevicePoolScheduleResult, { ok: false }> => {
  if (status.devices.length === 0) return { ok: false, poolId, reason: 'empty' };
  const offline = status.devices.filter((d) => d.skipReason === 'offline');
  if (offline.length === 0) return { ok: false, poolId, reason: 'all-paused' };
  return { offlineDeviceIds: offline.map((d) => d.deviceId), ok: false, poolId, reason: 'offline' };
};
