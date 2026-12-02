import { dataSelectors, messageStateSelectors, useConversationStore } from '../../store';
import { useChatMarkdown } from '../useChatMarkdown';

export const useMarkdown = (id: string, disableStreaming = false, content?: string) => {
  const isGenerating = useConversationStore(
    messageStateSelectors.isAssistantGroupItemGenerating(id),
  );

  const deviceImages = useConversationStore((state) => {
    const metadata = dataSelectors.getBlockMetadata(id)(state);
    return !!metadata?.operationId && !!metadata.heteroSessionId;
  });

  return useChatMarkdown({
    deviceImages,
    enableStream: !disableStreaming,
    content,
    id,
    isGenerating,
  });
};
