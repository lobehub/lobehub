'use client';

import { Grid, TooltipGroup } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import EmptyNavItem from '@/features/NavPanel/components/EmptyNavItem';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/slices/auth/selectors';

import TopicItem from './Item';
import { useGenerationTopicContext } from './StoreContext';
import { useTopicWindowing } from './useTopicWindowing';

interface TopicListProps {
  viewMode?: 'auto' | 'grid' | 'list';
  visibility?: 'private' | 'public';
}

const TopicsList = memo<TopicListProps>(({ viewMode = 'auto', visibility }) => {
  const { useStore, namespace } = useGenerationTopicContext();
  const { t } = useTranslation(namespace);
  const openNewGenerationTopic = useStore((s: any) => s.openNewGenerationTopic);
  const setNewGenerationTopicVisibility = useStore((s: any) => s.setNewGenerationTopicVisibility);
  const isLogin = useUserStore(authSelectors.isLogin);
  const useFetchGenerationTopics = useStore((s) => s.useFetchGenerationTopics);
  useFetchGenerationTopics(!!isLogin);
  const generationTopics = useStore((s) => s.generationTopics);
  const filteredTopics =
    visibility === 'private'
      ? generationTopics.filter((topic) => topic.visibility === 'private')
      : visibility === 'public'
        ? generationTopics.filter((topic) => topic.visibility !== 'private')
        : generationTopics;

  const isList = viewMode === 'list';

  const isEmpty = !filteredTopics || filteredTopics.length === 0;

  const handleCreate = () => {
    if (visibility) setNewGenerationTopicVisibility(visibility);
    openNewGenerationTopic();
  };

  const total = filteredTopics.length;
  const { count: windowedCount, hasMore, sentinelRef } = useTopicWindowing(total, true);
  const windowedTopics = filteredTopics.slice(0, windowedCount);

  if (isEmpty) {
    return <EmptyNavItem title={t('topic.createNew')} onClick={handleCreate} />;
  }

  const content = windowedTopics.map((topic) => (
    <TopicItem key={topic.id} showMoreInfo={isList} topic={topic} />
  ));

  return (
    <>
      {isList ? (
        content
      ) : (
        <TooltipGroup>
          <Grid gap={4} maxItemWidth={64} padding={6} rows={6} width={'100%'}>
            {content}
          </Grid>
        </TooltipGroup>
      )}
      {hasMore && <div ref={sentinelRef} style={{ height: 1 }} />}
    </>
  );
});

TopicsList.displayName = 'TopicsList';

export default TopicsList;
