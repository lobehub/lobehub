import type { DevicePoolListItem, DevicePoolStatus } from '@lobechat/types';

import { createReplicaState, type ReplicaState } from '@/libs/replica';

export interface State {
  /** Replica view of the scope's device pools (one entry, `DEVICE_POOLS_KEY`). */
  devicePoolsMap: Record<string, DevicePoolListItem[]>;
  devicePoolsReplica: ReplicaState<DevicePoolListItem[]>;
  /** Replica view of each pool's scheduling status, keyed by pool id. */
  devicePoolStatusMap: Record<string, DevicePoolStatus>;
  devicePoolStatusReplica: ReplicaState<DevicePoolStatus>;
}

export const initialState: State = {
  devicePoolsMap: {},
  devicePoolsReplica: createReplicaState(),
  devicePoolStatusMap: {},
  devicePoolStatusReplica: createReplicaState(),
};
