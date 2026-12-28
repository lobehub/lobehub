import type { ResourceCreators } from '@lobechat/types';

import { createReplicaState, type ReplicaState } from '@/libs/replica';

export interface ResourceCreatorState {
  /** Creators per listing, the view of the `resourceCreators` replica. */
  resourceCreatorsMap: Record<string, ResourceCreators>;
  resourceCreatorsReplica: ReplicaState<ResourceCreators>;
}

export const initialResourceCreatorState: ResourceCreatorState = {
  resourceCreatorsMap: {},
  resourceCreatorsReplica: createReplicaState(),
};
