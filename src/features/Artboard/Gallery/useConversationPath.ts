import { getProjectTopicPath } from '@/features/Projects/Layout/navigation';
import { useClientDataSWR } from '@/libs/swr';
import { artboardService } from '@/services/artboard';

import { ARTBOARD_SEARCH_PARAM } from '../useOpenArtboardFromRoute';

/**
 * The conversation an artboard was made in, opened with the board beside it;
 * null while loading or when the board has no conversation.
 */
export const useConversationPath = (topicId: string | null | undefined, artboardId: string) => {
  const { data: topic } = useClientDataSWR(topicId ? ['artboard-topic', topicId] : null, () =>
    artboardService.getConversation(topicId!),
  );
  if (!topicId || !topic) return null;
  // A board made outside a project opens its plain agent conversation.
  const path = topic.projectId
    ? getProjectTopicPath(topic.projectId, topicId)
    : topic.agentId
      ? `/agent/${topic.agentId}/${topicId}`
      : null;
  return path ? `${path}?${ARTBOARD_SEARCH_PARAM}=${artboardId}` : null;
};
