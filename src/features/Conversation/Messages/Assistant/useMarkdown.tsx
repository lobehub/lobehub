'use client';

import isEqual from 'fast-deep-equal';

import { dataSelectors, messageStateSelectors, useConversationStore } from '../../store';
import { useChatMarkdown } from '../useChatMarkdown';

export const useMarkdown = (id: string, disableStreaming = false, content?: string) => {
  const item = useConversationStore(dataSelectors.getDbMessageById(id), isEqual)!;
  const isGenerating = useConversationStore(messageStateSelectors.isMessageGenerating(id));

  return useChatMarkdown({
    deviceImages: !!item?.metadata?.operationId && !!item.metadata.heteroSessionId,
    citations: item?.search?.citations,
    enableStream: !disableStreaming,
    content,
    id,
    isGenerating,
  });
};
