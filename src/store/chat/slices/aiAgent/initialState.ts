import type { TaskStatusResult } from '@lobechat/types';

import { createReplicaState, type ReplicaState } from '@/libs/replica';

export interface ChatAIAgentState {
  activeGroupId?: string;
  /** Sub-agent task status by thread id, written only through its replica. */
  subAgentTaskStatusMap: Record<string, TaskStatusResult>;
  subAgentTaskStatusReplica: ReplicaState<TaskStatusResult>;
}

export const initialAiAgentState: ChatAIAgentState = {
  subAgentTaskStatusMap: {},
  subAgentTaskStatusReplica: createReplicaState<TaskStatusResult>(),
};
