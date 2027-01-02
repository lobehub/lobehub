'use client';

import { Button, Center, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import type { DocumentCommentsState } from '@/features/PageEditor/DocumentComments/useDocumentCommentsState';

import PanelThread from './PanelThread';

const styles = stylex.create({
  list: {
    marginBlockStart: 24,
    paddingBlockEnd: 32,
    paddingBlockStart: 16,
    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
});

interface CommentListProps {
  comments: DocumentCommentsState;
  /** Whether the body shows its text, without which no commented run can be told to be gone. */
  settled: boolean;
}

/** Below the body: comments that have no run in it to open them from. */
const CommentList = ({ comments, settled }: CommentListProps) => {
  const { t } = useTranslation('file');
  const { anchoredError, anchors, documentThreads, pinnedThread, reloadAnchored } = comments;
  // A linked comment may be on a page that is not loaded yet.
  const listed = pinnedThread ? [pinnedThread, ...comments.listThreads] : comments.listThreads;
  const threads = listed.filter(
    ({ root }) => !root.selectionAnchor || (settled && anchors.orphanedRootIds.has(root.id)),
  );
  const error = documentThreads.error ?? anchoredError;

  if (threads.length === 0 && !error && !comments.hasMoreListThreads) return null;

  return (
    <Flexbox gap={20} {...stylex.props(styles.list)}>
      <Text weight={600}>{t('pageEditor.comments.title')}</Text>
      {threads.map((thread) => (
        <PanelThread
          comments={comments}
          key={thread.root.id}
          replyCount={thread.replyCount}
          root={thread.root}
          onMutated={thread === pinnedThread ? comments.refreshPinned : comments.refresh}
        />
      ))}
      {error ? (
        <AsyncError
          error={error}
          retrying={documentThreads.isRetrying || comments.isAnchoredRetrying}
          variant={'inline'}
          onRetry={() => void Promise.all([documentThreads.reload(), reloadAnchored()])}
        />
      ) : (
        comments.hasMoreListThreads && (
          <Center>
            <Button
              loading={comments.isLoadingMoreListThreads}
              size={'small'}
              variant={'ghost'}
              onClick={() => void comments.loadMoreListThreads()}
            >
              {t('pageEditor.comments.loadMore')}
            </Button>
          </Center>
        )
      )}
    </Flexbox>
  );
};

export default CommentList;
