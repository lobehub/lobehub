'use client';

import { Flexbox } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo, useEffect, useRef } from 'react';
import { type VListHandle } from 'virtua';
import { VList } from 'virtua';

import AsyncError from '@/components/AsyncError';
import { useAutoLoadMoreTopics } from '@/features/AgentSidebar/Topic/AllTopicsDrawer/useAutoLoadMoreTopics';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import TopicEmpty from '@/features/TopicEmpty';
import { useSidebarTopicSearch } from '@/hooks/useSidebarTopicSearch';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import TopicItem from '../List/Item';

interface ContentProps {
  open: boolean;
  searchKeyword: string;
}

const Content = memo<ContentProps>(({ open, searchKeyword }) => {
  const virtuaRef = useRef<VListHandle>(null);

  const [
    activeTopicId,
    activeThreadId,
    isLoadingMore,
    loadMoreError,
    isExpandingPageSize,
    loadMoreTopics,
  ] = useChatStore((s) => [
    s.activeTopicId,
    s.activeThreadId,
    topicSelectors.isLoadingMoreTopics(s),
    topicSelectors.loadMoreTopicsError(s),
    topicSelectors.isExpandingPageSize(s),
    s.loadMoreTopics,
  ]);

  // Use server-side search if there's a keyword
  const trimmedKeyword = searchKeyword.trim();
  const isSearching = trimmedKeyword.length > 0;

  // Set searching state and trigger search
  useEffect(() => {
    if (isSearching) {
      useChatStore.setState({ isSearchingTopic: true });
    } else {
      // Reset search results when clearing search
      useChatStore.setState({ isSearchingTopic: false, searchTopics: [] });
    }
  }, [isSearching]);

  // Only search when there's a keyword (pass undefined to disable SWR)
  useSidebarTopicSearch(isSearching ? trimmedKeyword : undefined);

  const searchResults = useChatStore(topicSelectors.searchTopics, isEqual);
  const allTopicList = useChatStore(topicSelectors.displayTopics, isEqual);
  const isSearchingTopic = useChatStore(topicSelectors.isSearchingTopic);

  // Use search results if searching, otherwise use regular list
  const activeTopicList = isSearching ? searchResults : allTopicList;
  const count = activeTopicList?.length || 0;

  // Page in more topics while the list's bottom is in view (fills the viewport
  // on open, follows scrolling, and survives pages that add no new rows).
  const handleScroll = useAutoLoadMoreTopics({
    count,
    enabled: open && !isSearching,
    listRef: virtuaRef,
  });

  const showLoading = (isLoadingMore || isExpandingPageSize) && !isSearching;
  const showSearchLoading = isSearching && isSearchingTopic;
  const showLoadMoreError = !isSearching && !!loadMoreError && !isLoadingMore;

  // Show empty state when no topics
  if (count === 0 && showLoadMoreError) {
    return (
      <Flexbox padding={12}>
        <AsyncError
          error={loadMoreError}
          variant={'block'}
          onRetry={() => {
            void loadMoreTopics();
          }}
        />
      </Flexbox>
    );
  }

  if (count === 0 && !showLoading && !showSearchLoading) {
    return <TopicEmpty search={Boolean(searchKeyword)} />;
  }

  // Show loading when searching
  if (showSearchLoading) {
    return (
      <Flexbox gap={1} paddingBlock={1} paddingInline={4}>
        <SkeletonList rows={5} />
      </Flexbox>
    );
  }

  return (
    <VList
      bufferSize={typeof window !== 'undefined' ? window.innerHeight : 0}
      ref={virtuaRef}
      style={{ height: '100%' }}
      onScroll={handleScroll}
    >
      {activeTopicList?.map((topic) => (
        <Flexbox gap={1} key={topic.id} padding={'4px 8px'}>
          <TopicItem
            active={activeTopicId === topic.id}
            fav={topic.favorite}
            id={topic.id}
            status={topic.status}
            threadId={activeThreadId}
            title={topic.title}
          />
        </Flexbox>
      ))}
      {showLoading && (
        <Flexbox padding={'4px 8px'}>
          <SkeletonList rows={3} />
        </Flexbox>
      )}
      {showLoadMoreError && (
        <Flexbox padding={'4px 8px'}>
          <AsyncError
            error={loadMoreError}
            variant={'inline'}
            onRetry={() => {
              void loadMoreTopics();
            }}
          />
        </Flexbox>
      )}
    </VList>
  );
});

Content.displayName = 'AllTopicsDrawerContent';

export default Content;
