import { memo } from 'react';

import { useAgentStore } from '@/store/agent';
import { useNotebookStore } from '@/store/notebook';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import { useConversationStore } from '../../store';

/**
 * Starts the side-data syncs a conversation needs (agent config, notebook
 * documents) without rendering anything.
 *
 * These syncs live in their own leaf on purpose: every sync hook re-renders its
 * caller on each fetch-lifecycle flip (hydrated, validating, settled). Called
 * from the message list, each flip re-rendered the whole list on first open.
 * Here a flip only re-renders this null leaf.
 */
export const useConversationContextSync = () => {
  const agentId = useConversationStore((s) => s.context.agentId);
  const topicId = useConversationStore((s) => s.context.topicId);
  // Topic shares may be anonymous.
  const isSharePage = useConversationStore((s) => !!s.context.topicShareId);
  const isLogin = useUserStore(authSelectors.isLogin);

  // Loads this conversation's agent meta so message author titles resolve via
  // useAgentMeta instead of "Untitled Agent". Route layouts only init the
  // active agent; secondary mounts (e.g. the share page) never do. SWR dedupes
  // against the route-level init.
  const useFetchAgentConfig = useAgentStore((s) => s.useFetchAgentConfig);
  useFetchAgentConfig(isLogin, agentId);

  // The agent-document list is intentionally not pre-warmed here: nothing in
  // the message list renders it, and the surfaces that do fetch on mount.
  const useFetchDocuments = useNotebookStore((s) => s.useFetchDocuments);
  useFetchDocuments(isSharePage ? undefined : (topicId ?? undefined));
};

const ConversationContextLoader = memo(() => {
  useConversationContextSync();
  return null;
});

ConversationContextLoader.displayName = 'ConversationContextLoader';

export default ConversationContextLoader;
