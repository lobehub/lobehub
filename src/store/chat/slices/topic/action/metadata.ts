import type { UpdateTopicMetadataInput } from '@lobechat/types';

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
