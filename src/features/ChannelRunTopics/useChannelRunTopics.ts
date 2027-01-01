import { useChatStore } from '@/store/chat';

/**
 * The Agent's Channel run topics the caller may read, read only while the 「Channel」 source is
 * picked. Members keep asking the Agent in its Channels without notifying this page: the chat
 * store's live replica re-reads on a Channel's change notice, and like the idle Channel list
 * without push. Every mounted sidebar reader shares one replica entry and dedupe window.
 */
export const useChannelRunTopics = (agentId: string | undefined, enabled: boolean) => {
  const useFetchChannelRunTopics = useChatStore((s) => s.useFetchChannelRunTopics);
  const sync = useFetchChannelRunTopics(enabled && agentId ? agentId : null);
  const data = useChatStore((s) => (agentId ? s.channelRunTopicsMap[agentId] : undefined));
  return {
    error: enabled && !data ? sync.error : undefined,
    loading: enabled && data === undefined && sync.error == null,
    retry: () => void sync.revalidate(),
    topics: enabled ? (data ?? []) : [],
  };
};
