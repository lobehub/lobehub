import type { DevicePoolListItem, DevicePoolStatus } from '@lobechat/types';

import { createReplicaState, type ReplicaState } from '@/libs/replica';

export interface State {
  /** Replica view of the scope's device pools (one entry, `DEVICE_POOLS_KEY`). */
  devicePoolsMap: Record<string, DevicePoolListItem[]>;
  devicePoolsReplica: ReplicaState<DevicePoolListItem[]>;
  /** Replica view of every pool's scheduling status (one entry, `DEVICE_POOLS_KEY`), by pool id. */
  devicePoolStatusMap: Record<string, Record<string, DevicePoolStatus>>;
  devicePoolStatusReplica: ReplicaState<Record<string, DevicePoolStatus>>;
}

export const initialState: State = {
  devicePoolsMap: {},
  devicePoolsReplica: createReplicaState(),
  devicePoolStatusMap: {},
  devicePoolStatusReplica: createReplicaState(),
};
