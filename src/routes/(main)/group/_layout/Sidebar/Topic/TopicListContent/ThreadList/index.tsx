import { ThreadType } from '@lobechat/types';
import { ScrollShadow } from '@lobehub/ui';
import { memo, useMemo } from 'react';

import { isSubagentThread } from '@/features/AgentSidebar/Topic/TopicListContent/ThreadList/subagent';
import { useFlowSourceIds } from '@/features/GroupFlow/useFlowRuns';
import { useFetchThreads } from '@/hooks/useFetchThreads';
import { useScrollActiveThreadIntoView } from '@/hooks/useScrollActiveThreadIntoView';
import { useGroupContext } from '@/routes/(main)/group/features/Conversation/useGroupContext';
import { useChatStore } from '@/store/chat';
import { threadSelectors } from '@/store/chat/selectors';

import ThreadItem from './ThreadItem';

// Cap the nested thread list so a topic with many threads doesn't push the rest
// of the topic list off-screen; the overflow scrolls within the list itself.
// ~9 rows (NavItem 36px + 1px gap).
const MAX_HEIGHT = 9 * 37;

const ThreadList = memo(() => {
  const [id, activeThreadId] = useChatStore((s) => [s.activeTopicId, s.activeThreadId]);
  const allThreads = useChatStore(threadSelectors.getThreadsByTopic(id));
  // The runs are in the main conversation, also while a thread is open.
  const flowSourceIds = useFlowSourceIds({ ...useGroupContext(), scope: 'group', threadId: null });
  // One run opens a thread per member and step; those are reached from the run.
  const threads = useMemo(
    () =>
      allThreads?.filter(
        (thread) =>
          thread.id === activeThreadId ||
          !thread.sourceMessageId ||
          !flowSourceIds.has(thread.sourceMessageId),
      ),
    [activeThreadId, allThreads, flowSourceIds],
  );

  useFetchThreads(id);

  const containerRef = useScrollActiveThreadIntoView(activeThreadId, threads?.length);

  if (!threads || threads.length === 0) return;

  return (
    <ScrollShadow
      gap={1}
      paddingBlock={1}
      ref={containerRef}
      size={12}
      style={{ maxHeight: MAX_HEIGHT }}
    >
      {threads?.map((item, index) => (
        <ThreadItem
          deletable={!isSubagentThread(item)}
          id={item.id}
          index={index}
          isSubagent={item.type === ThreadType.Isolation}
          key={item.id}
          title={item.title}
        />
      ))}
    </ScrollShadow>
  );
});

ThreadList.displayName = 'ThreadList';

export default ThreadList;
