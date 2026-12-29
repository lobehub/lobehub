import { createReplica } from 'local-replica/react';

import { defineReplica, replicaSWRDriver } from '@/libs/replica';
import { createLoopClient } from '@/services/agentLoop';

interface ThreadRunInput {
  /** When a run of the topic last started or ended. */
  changedAt: number;
  threadId: string;
  topicId: string;
  workspaceId: string | null;
}

interface ThreadRun extends Awaited<ReturnType<ReturnType<typeof createLoopClient>['threadRun']>> {
  /** The moment this was asked for. An older answer may name a run that ended. */
  changedAt: number;
}

export const threadRuns = createReplica<ThreadRunInput, ThreadRun>(
  defineReplica<ThreadRunInput, ThreadRun>({
    fetcher: async ({ changedAt, threadId, topicId, workspaceId }) => ({
      ...(await createLoopClient(workspaceId).threadRun({ threadId, topicId })),
      changedAt,
    }),
    key: ({ threadId, topicId, workspaceId }) => JSON.stringify([workspaceId, topicId, threadId]),
    name: 'conversation-thread-run',
    query: ({ changedAt }) => ({ changedAt }),
    storage: 'memory',
    version: 1,
  }),
  { driver: replicaSWRDriver },
);
