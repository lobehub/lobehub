import { createReplica } from 'local-replica/react';

import { defineReplica, replicaSWRDriver } from '@/libs/replica';
import { topicService } from '@/services/topic';

type TopicEngineState = Awaited<ReturnType<typeof topicService.getTopicHarness>>;

interface TopicEngineInput {
  /** What the client knows was chosen, and the run it knows of: another one asks again. */
  choice: string;
  operationId?: string;
  topicId: string;
}

export const topicEngineStates = createReplica<TopicEngineInput, TopicEngineState>(
  defineReplica<TopicEngineInput, TopicEngineState>({
    fetcher: ({ topicId }) => topicService.getTopicHarness(topicId),
    key: ({ topicId }) => topicId,
    name: 'topic-engine-state',
    query: ({ choice, operationId }) => ({ choice, operationId }),
    storage: 'memory',
    version: 1,
  }),
  { driver: replicaSWRDriver },
);
