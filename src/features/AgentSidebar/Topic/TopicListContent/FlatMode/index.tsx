'use client';

import { Flexbox } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { MoreHorizontal } from 'lucide-react';
import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { mergeChannelRunTopicsIntoList } from '@/features/ChannelRunTopics/mergeIntoTopicList';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { useUserStore } from '@/store/user';
import { preferenceSelectors } from '@/store/user/selectors';

import { useScrollActiveTopicIntoView } from '../../hooks/useScrollActiveTopicIntoView';
import { useSidebarChannelRunTopics } from '../../hooks/useSidebarChannelRunTopics';
import { useNavigateToAgentTopics } from '../../hooks/useTopicNavigation';
import { useScopedSidebarTopics } from '../../useScopedTopics';
import TopicRows from '../TopicRows';

const FlatMode = memo(() => {
  const { t } = useTranslation('chat');
  const navigateToAgentTopics = useNavigateToAgentTopics();
  const topicPageSize = useGlobalStore(systemStatusSelectors.topicPageSize);
  const topicSortBy = useUserStore(preferenceSelectors.topicSortBy);
  const topicIncludeCompleted = useUserStore(preferenceSelectors.topicIncludeCompleted);

  const [hasMore, isExpandingPageSize, activeAgentId, agentActiveTopicId] = useChatStore((s) => [
    topicSelectors.hasMoreTopicsForSidebar(s),
    topicSelectors.isExpandingPageSize(s),
    s.activeAgentId,
    s.activeTopicId,
  ]);

  const agentTopicList = useChatStore(
    topicSelectors.displayTopicsForSidebar(topicPageSize, topicSortBy, topicIncludeCompleted),
    isEqual,
  );
  const scoped = useScopedSidebarTopics(topicPageSize, topicSortBy, 'flat', topicIncludeCompleted);
  const activeTopicList = scoped.scope ? scoped.topics : agentTopicList;
  const activeTopicId = scoped.scope ? scoped.activeTopicId : agentActiveTopicId;
  // With the 「Channel」 source picked, the Agent's Channel runs sit among its own topics by time.
  const { topics: channelRunTopics } = useSidebarChannelRunTopics();
  const rows = useMemo(
    () =>
      !scoped.scope && channelRunTopics.length > 0
        ? mergeChannelRunTopicsIntoList(activeTopicList ?? [], channelRunTopics, topicSortBy)
        : undefined,
    [activeTopicList, channelRunTopics, scoped.scope, topicSortBy],
  );
  const renderedTopicIds = useMemo(
    () => activeTopicList?.map((topic) => topic.id).join(':') ?? '',
    [activeTopicList],
  );
  const listRef = useScrollActiveTopicIntoView(activeTopicId, renderedTopicIds);

  return (
    <Flexbox gap={1} ref={listRef}>
      <TopicRows rows={rows} topics={activeTopicList} />
      {scoped.scope && scoped.hasMore && (
        <NavItem icon={MoreHorizontal} title={t('topic.viewAll')} onClick={scoped.loadMore} />
      )}
      {!scoped.scope && isExpandingPageSize && <SkeletonList rows={3} />}
      {!scoped.scope && hasMore && !isExpandingPageSize && activeAgentId && (
        <NavItem
          icon={MoreHorizontal}
          title={t('topic.viewAll')}
          onClick={() => navigateToAgentTopics(activeAgentId)}
        />
      )}
    </Flexbox>
  );
});

FlatMode.displayName = 'FlatMode';

export default FlatMode;
