import { useCallback } from 'react';

import { openShareModal } from '@/features/ShareModal';
import { getAgentStoreState } from '@/store/agent';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';

interface TopicShareTarget {
  agentId: string;
  threadId?: string | null;
  title: string;
  topicId: string;
}

/** Opens Share for any topic; without link sharing only the export is left of it. */
export const useOpenTopicShare = () => {
  const enableTopicLinkShare = useServerConfigStore(serverConfigSelectors.enableBusinessFeatures);

  return useCallback(
    async ({ agentId, threadId, title, topicId }: TopicShareTarget) => {
      // The export names the agent; a list outside its page may not have loaded it.
      void getAgentStoreState().prefetchAgentConfig(agentId);
      const openExport = () => {
        void openShareModal({
          // Name every part: what is left out falls back to the open conversation.
          context: { agentId, groupId: undefined, threadId: threadId ?? null, topicId },
          title,
        });
      };
      if (!enableTopicLinkShare) return openExport();

      const { openShareDialog } = await import('./ShareDialog');
      openShareDialog({ agentId, onExport: openExport, title, topicId });
    },
    [enableTopicLinkShare],
  );
};
