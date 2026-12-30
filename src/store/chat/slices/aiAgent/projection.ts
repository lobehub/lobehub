import type { TaskStatusResult } from '@lobechat/types';

import { defineReplica } from '@/libs/replica';

export interface SubAgentTaskStatusParams {
  threadId: string;
  /** The conversation the task card sits in; its runs' notices re-read the status. */
  topicId?: string;
}

/**
 * Status of one sub-agent task (`subAgentTaskStatusMap[threadId]`), read by its task card. It is
 * live state that a reload re-reads, so it stays in memory.
 */
export const subAgentTaskStatusResource = defineReplica<SubAgentTaskStatusParams, TaskStatusResult>(
  {
    key: ({ threadId }) => threadId,
    name: 'subAgentTaskStatus',
    storage: 'memory',
    version: 1,
  },
);
