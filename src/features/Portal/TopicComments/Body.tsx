import { Button, Center, Empty, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { MessageCircle } from 'lucide-react';
import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import SurfaceSkeleton from '@/components/Skeleton/Surface';
import { useTopicCommentThreads } from '@/features/TopicComment/hooks';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';
import { useTopicCommentStore } from '@/store/topicComment';

import CommentCard from './CommentCard';
import Composer from './Composer';
import { styles } from './styles';
import { useTopicCommentEvents } from './useTopicCommentEvents';

const Body = memo(() => {
  const { t } = useTranslation('chat');
  const view = useChatStore(chatPortalSelectors.topicCommentsView);
  const openThread = useChatStore((s) => s.openTopicCommentThread);
  const {
    error,
    hasMore,
    isInitialError,
    isLoadingInitial,
    isLoadingMore,
    isRetrying,
    items,
    loadMore,
    pendingCommentIds,
    reload,
  } = useTopicCommentThreads(view?.topicId, view?.messageId);
  const topicId = view?.topicId;
  const revalidateSummary = useTopicCommentStore((s) => s.revalidateTopicCommentSummary);
  const refresh = useCallback(
    () =>
      topicId
        ? Promise.all([reload(), revalidateSummary(topicId)]).then(() => undefined)
        : Promise.resolve(),
    [reload, revalidateSummary, topicId],
  );
  useTopicCommentEvents(topicId, refresh);

  if (!view) return null;
  if (isInitialError) {
    return (
      <Flexbox className={stylex.props(styles.body).className}>
        <AsyncError error={error} variant={'page'} onRetry={() => void reload()} />
      </Flexbox>
    );
  }

  return (
    <Flexbox className={stylex.props(styles.body).className}>
      <Flexbox className={stylex.props(styles.list).className}>
        {isLoadingInitial ? (
          <SurfaceSkeleton header={false} variant={'list'} />
        ) : items.length === 0 ? (
          <Center className={stylex.props(styles.empty).className}>
            <Empty description={t('topicComment.empty')} icon={MessageCircle} />
          </Center>
        ) : (
          items.map(({ replyCount, root }) => {
            const pending = pendingCommentIds.has(root.id);
            return (
              <CommentCard
                divided
                comment={root}
                key={root.id}
                pending={pending}
                replyCount={replyCount}
                onMutated={() => void reload()}
                onOpenThread={
                  pending ? undefined : () => openThread(view.topicId, root.id, root, replyCount)
                }
              />
            );
          })
        )}
        {error ? (
          <AsyncError
            error={error}
            retrying={isRetrying}
            variant={'inline'}
            onRetry={() => void reload()}
          />
        ) : (
          hasMore && (
            <Center paddingBlock={12}>
              <Button loading={isLoadingMore} variant={'ghost'} onClick={() => void loadMore()}>
                {t('topicComment.loadMore')}
              </Button>
            </Center>
          )
        )}
      </Flexbox>
      <Composer messageId={view.messageId} topicId={view.topicId} onCreated={() => void reload()} />
    </Flexbox>
  );
});

export default Body;
