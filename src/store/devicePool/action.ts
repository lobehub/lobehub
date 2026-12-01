import type { DevicePoolListItem, DevicePoolStatus } from '@lobechat/types';
import isEqual from 'fast-deep-equal';
import { type StateCreator } from 'zustand';

import { createReplicaSlice, recordLens, type ReplicaSyncResult } from '@/libs/replica';
import { devicePoolService } from '@/services/devicePool';
import { type StoreSetter } from '@/store/types';
import { flattenActions } from '@/store/utils/flattenActions';

import { initialState, type State } from './initialState';
import { DEVICE_POOLS_KEY, devicePoolsResource, devicePoolStatusResource } from './projection';

export type Action = Pick<ActionImpl, keyof ActionImpl>;
export type Store = State & Action;

type Setter = StoreSetter<Store>;

const sameValue = <T>(incoming: T, confirmed: T | undefined) =>
  isEqual(incoming, confirmed) ? undefined : incoming;

/** Members of `pool` reordered to follow `deviceIds` (gateway ids), unnamed ones after. */
export const reorderPoolMembers = (
  pool: DevicePoolListItem,
  deviceIds: string[],
): DevicePoolListItem => {
  const rank = new Map(deviceIds.map((id, index) => [id, index]));
  // A member the caller cannot see has no gateway id: it keeps its place after the named ones.
  const rankOf = (deviceId: string | null, index: number) =>
    (deviceId ? rank.get(deviceId) : undefined) ?? deviceIds.length + index;
  const members = pool.members
    .map((member, index) => ({ index, member }))
    .sort(
      (a, b) =>
        rankOf(a.member.gatewayDeviceId, a.index) - rankOf(b.member.gatewayDeviceId, b.index),
    )
    .map(({ member }, priority) => ({ ...member, priority }));
  return { ...pool, members };
};

/**
 * Device pools: named sets of devices an agent can run on instead of one
 * device. Paints from the local replica on a reload and converges on the
 * server in the background; writes re-read the list and the pool's status.
 */
export class ActionImpl {
  readonly #pools;
  readonly #status;
  /** The last reorder save of each pool; the next one waits for it, so the latest drop wins. */
  #reorders = new Map<string, Promise<unknown>>();

  constructor(set: Setter, get: () => Store, _api?: unknown) {
    void _api;
    this.#pools = createReplicaSlice(devicePoolsResource, {
      actionPrefix: 'devicePools',
      fetcher: () => devicePoolService.list(),
      get,
      merge: sameValue,
      set,
      stateKey: 'devicePoolsReplica',
      view: recordLens<Store, DevicePoolListItem[]>('devicePoolsMap'),
    });
    this.#status = createReplicaSlice(devicePoolStatusResource, {
      actionPrefix: 'devicePoolStatus',
      fetcher: () => devicePoolService.listStatuses(),
      get,
      merge: sameValue,
      set,
      stateKey: 'devicePoolStatusReplica',
      view: recordLens<Store, Record<string, DevicePoolStatus>>('devicePoolStatusMap'),
    });
  }

  useFetchDevicePools = (enabled = true): ReplicaSyncResult =>
    this.#pools.useSync(enabled ? DEVICE_POOLS_KEY : null, { revalidateOnFocus: false });

  /** The open pool list polls every pool's status in one request: it moves with every run. */
  useFetchDevicePoolStatuses = (
    enabled = true,
    schedule?: { refreshInterval?: number },
  ): ReplicaSyncResult =>
    this.#status.useSync(enabled ? DEVICE_POOLS_KEY : null, {
      revalidateOnFocus: false,
      ...schedule,
    });

  /** Re-read the pools, e.g. after an agent bound to or left one. */
  refreshDevicePools = async () => {
    await this.#refresh(this.#pools, DEVICE_POOLS_KEY);
  };

  createDevicePool = async (params: { description?: string | null; name: string }) => {
    const pool = await devicePoolService.create(params);
    await this.#refresh(this.#pools, DEVICE_POOLS_KEY);
    return pool;
  };

  updateDevicePool = async (params: { description?: string | null; id: string; name?: string }) => {
    await this.#pools.optimistic(
      DEVICE_POOLS_KEY,
      (pools) => pools.map((pool) => (pool.id === params.id ? { ...pool, ...params } : pool)),
      () => devicePoolService.update(params),
    );
    await this.#refresh(this.#pools, DEVICE_POOLS_KEY);
  };

  deleteDevicePool = async (poolId: string) => {
    await this.#pools.optimistic(
      DEVICE_POOLS_KEY,
      (pools) => pools.filter((pool) => pool.id !== poolId),
      () => devicePoolService.delete(poolId),
    );
    await this.#refresh(this.#pools, DEVICE_POOLS_KEY);
  };

  /** Add a device (gateway id) to a pool, or change its priority / paused state. */
  setDevicePoolMember = async (params: {
    deviceId: string;
    paused?: boolean;
    poolId: string;
    priority?: number;
  }) => {
    await devicePoolService.setMember(params);
    await this.#refreshPool();
  };

  /** Save a pool's priority order (the dragged device order); the list takes it at once. */
  reorderDevicePoolMembers = async (poolId: string, deviceIds: string[]) => {
    await this.#pools.optimistic(
      DEVICE_POOLS_KEY,
      (pools) =>
        pools.map((pool) => (pool.id === poolId ? reorderPoolMembers(pool, deviceIds) : pool)),
      () => {
        // Saves run one after another: two in flight could commit out of order.
        const previous = this.#reorders.get(poolId) ?? Promise.resolve();
        const save = previous
          .catch(() => {})
          .then(() => devicePoolService.reorderMembers(poolId, deviceIds));
        this.#reorders.set(poolId, save);
        return save;
      },
    );
    await this.#refreshPool();
  };

  /** Remove a member by its row id (`DevicePoolMemberView.id`). */
  removeDevicePoolMember = async (poolId: string, memberId: string) => {
    await devicePoolService.removeMember(poolId, memberId);
    await this.#refreshPool();
  };

  /** Re-read the pools and every pool's status after a membership write. */
  #refreshPool = async () => {
    await Promise.all([
      this.#refresh(this.#pools, DEVICE_POOLS_KEY),
      this.#refresh(this.#status, DEVICE_POOLS_KEY),
    ]);
  };

  #refresh = async (
    slice: { fetch: (params: string, options?: { fresh?: boolean }) => Promise<unknown> },
    key: string,
  ) => {
    try {
      await slice.fetch(key, { fresh: true });
    } catch (error) {
      console.error('[devicePool:refresh]', error);
    }
  };
}

export const store: StateCreator<Store> = (...parameters: Parameters<StateCreator<Store>>) => ({
  ...initialState,
  ...flattenActions<Action>([new ActionImpl(...parameters)]),
});
