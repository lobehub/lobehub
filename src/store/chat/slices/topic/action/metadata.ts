import type { AgentHarness, UpdateTopicMetadataInput } from '@lobechat/types';

import { aiAgentService } from '@/services/aiAgent';
import { topicService } from '@/services/topic';
import type { ChatStore } from '@/store/chat';

import { topicSelectors } from '../selectors';

export const persistTopicMetadata = async (
  { id, metadata }: { id: string; metadata: UpdateTopicMetadataInput },
  get: () => ChatStore,
): Promise<void> => {
  const topic = topicSelectors.getTopicById(id)(get());
  if (!topic) {
    await topicService.updateTopicMetadata(id, metadata);
    await get()
      .refreshTopic()
      .catch(() => undefined);
    return;
  }

  // Optimistic update with merged metadata
  const mergedMetadata = { ...topic.metadata, ...metadata };
  get().internal_dispatchTopic({
    type: 'updateTopic',
    id,
    value: { metadata: mergedMetadata },
  });

  try {
    await topicService.updateTopicMetadata(id, metadata);
  } catch (error) {
    get().internal_dispatchTopic({
      type: 'updateTopic',
      id,
      value: { metadata: topic.metadata },
    });
    throw error;
  }
  await get()
    .refreshTopic()
    .catch(() => undefined);
};

/**
 * Choose the engine of a topic, from its next round on. Sends follow it only once the server has
 * saved it.
 */
export const switchTopicEngine = async (id: string, engine: AgentHarness, get: () => ChatStore) => {
  const state = await topicService.switchTopicHarness(id, engine);
  const latest = topicSelectors.getTopicById(id)(get());
  if (latest)
    get().internal_dispatchTopic({
      type: 'updateTopic',
      id,
      value: { metadata: { ...latest.metadata, harnessUpgrade: state.change } },
    });
  await get()
    .refreshTopic()
    .catch(() => undefined);
  return state;
};

/** End rounds of a topic, wherever they were started and also while they wait for an answer. */
export const stopTopicRounds = async (
  topicId: string,
  operationIds: string[],
  get: () => ChatStore,
) => {
  const messages = Object.values(get().dbMessagesMap).flat();
  await Promise.all(
    operationIds.map(async (operationId) => {
      const asking = messages.filter(
        ({ pluginIntervention }) =>
          pluginIntervention?.status === 'pending' &&
          pluginIntervention.operationId === operationId,
      );
      const batches = new Map(asking.map((m) => [m.pluginIntervention?.batchId, m]));
      const [first] = batches.values();
      if (!first?.pluginIntervention?.batchId)
        return aiAgentService.interruptTask({ operationId, topicId });
      // Its cards have to close with it.
      const { batchId } = first.pluginIntervention;
      await get().stopPendingApproval(
        asking.filter((m) => m.pluginIntervention?.batchId === batchId).map(({ id }) => id),
        { agentId: first.agentId ?? get().activeAgentId, threadId: first.threadId, topicId },
      );
    }),
  );
  await get().refreshMessages();
};
