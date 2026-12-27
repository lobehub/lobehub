import type { WorkflowContext } from '@upstash/workflow';

import { getServerDB } from '@/database/server';
import { ExpertiseIngestionService } from '@/server/services/expertise/ingestion';
import { runStep } from '@/server/workflows/step';

import { ExpertiseHistoryWorkflow } from '.';
import type { ExpertiseHistoryWorkflowPayload } from './types';

const WORKFLOW_TOPIC_BATCH_SIZE = 50;

export const runExpertiseHistoryWorkflow = async (
  context: WorkflowContext<ExpertiseHistoryWorkflowPayload>,
) => {
  const payload = context.requestPayload;

  if (payload.topicIds) {
    const batch = payload.topicIds.slice(0, WORKFLOW_TOPIC_BATCH_SIZE);
    const rest = payload.topicIds.slice(WORKFLOW_TOPIC_BATCH_SIZE);

    for (const topicId of batch) {
      await runStep(context, `expertise-history:schedule:${topicId}`, () =>
        ExpertiseHistoryWorkflow.triggerTopic({
          agentId: payload.agentId,
          topicId,
          userId: payload.userId,
          workspaceId: payload.workspaceId,
        }),
      );
    }

    if (rest.length > 0) {
      await runStep(context, `expertise-history:next:${rest[0]}`, () =>
        ExpertiseHistoryWorkflow.trigger({
          ...payload,
          topicIds: rest,
        }),
      );
    }

    return { scanned: batch.length };
  }

  const topics = await runStep(context, 'expertise-history:list-topics', async () => {
    const db = await getServerDB();
    return new ExpertiseIngestionService(
      db,
      payload.userId,
      payload.workspaceId,
    ).listHistoricalTopics(payload.agentId, {
      cursor: payload.cursor
        ? {
            lastActivityAt: new Date(payload.cursor.lastActivityAt),
            topicId: payload.cursor.topicId,
          }
        : undefined,
      limit: WORKFLOW_TOPIC_BATCH_SIZE,
    });
  });

  for (const topic of topics) {
    await runStep(context, `expertise-history:schedule:${topic.topicId}`, () =>
      ExpertiseHistoryWorkflow.triggerTopic({
        agentId: payload.agentId,
        topicId: topic.topicId,
        userId: payload.userId,
        workspaceId: payload.workspaceId,
      }),
    );
  }

  const last = topics.at(-1);
  if (topics.length === WORKFLOW_TOPIC_BATCH_SIZE && last?.lastActivityAt) {
    await runStep(context, `expertise-history:next:${last.topicId}`, () =>
      ExpertiseHistoryWorkflow.trigger({
        ...payload,
        cursor: { lastActivityAt: String(last.lastActivityAt), topicId: last.topicId },
      }),
    );
  }

  return { scanned: topics.length };
};
