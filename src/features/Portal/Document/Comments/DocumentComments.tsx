'use client';

import { useCallback, useEffect, useRef } from 'react';

import Composer from '@/features/PageEditor/DocumentComments/Composer';
import { useDocumentComments } from '@/features/PageEditor/DocumentComments/context';
import type { DocumentCommentsState } from '@/features/PageEditor/DocumentComments/useDocumentCommentsState';
import { usePageEditorStore } from '@/features/PageEditor/store';
import { usePermission } from '@/hooks/usePermission';

import CommentList from './CommentList';
import FloatingCard from './FloatingCard';
import { handoffActions } from './handoffStore';
import { useHandoffTarget } from './handoffTarget';
import PanelThread from './PanelThread';

const OpenCard = ({ comments }: { comments: DocumentCommentsState }) => {
  const { anchors, documentId, handleCreate, paneRef } = comments;
  const { getAnchorRange, getPendingAnchorRange, resolvedAt, selectedRootId, selectRoot } = anchors;
  const { allowed: canComment } = usePermission('create_content');
  const target = useHandoffTarget();
  const writing = usePageEditorStore((s) => s.pendingCommentAnchor?.documentId === documentId);
  // Another selection can be made while the box is open; the card follows it.
  const pick = usePageEditorStore((s) => s.pendingCommentAnchorVersion);
  const getSelectedRange = useCallback(
    () => (selectedRootId ? getAnchorRange(selectedRootId) : null),
    [getAnchorRange, selectedRootId],
  );
  const dismiss = useCallback(() => selectRoot(null), [selectRoot]);
  useOpenLinkedComment(comments);

  if (writing && canComment)
    return (
      <FloatingCard
        getRange={getPendingAnchorRange}
        key={'new'}
        revision={resolvedAt + pick}
        scrollRef={paneRef}
      >
        <Composer
          anchorMode={'gutter'}
          documentId={documentId}
          onSubmit={async (input) => {
            const { id } = await handleCreate(input);
            if (target) handoffActions.mark(documentId, id);
          }}
        />
      </FloatingCard>
    );

  const pinned = comments.pinnedThreadInGutter;
  const thread =
    pinned?.root.id === selectedRootId
      ? pinned
      : comments.gutterThreads.find(({ root }) => root.id === selectedRootId);
  if (!thread) return null;

  return (
    <FloatingCard
      getRange={getSelectedRange}
      key={thread.root.id}
      revision={resolvedAt}
      scrollRef={paneRef}
      onDismiss={dismiss}
    >
      <PanelThread
        comments={comments}
        replyCount={thread.replyCount}
        root={thread.root}
        showQuote={false}
        onMutated={thread === pinned ? comments.refreshPinned : comments.refresh}
      />
    </FloatingCard>
  );
};

/** Open the comment the address links to, once its run is in the body. */
const useOpenLinkedComment = ({ anchors, focus }: DocumentCommentsState) => {
  const { getAnchorMatch, locateInBody, resolvedAt } = anchors;
  const openedRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    // A run picked in the body is on screen, and its card is open.
    if (!focus?.scroll || openedRef.current === focus.token) return;
    if (!getAnchorMatch(focus.rootCommentId)) return;
    openedRef.current = focus.token;
    locateInBody(focus.rootCommentId);
  }, [focus, getAnchorMatch, locateInBody, resolvedAt]);
};

/** The comment being written or read at its run, and below the body those without a run. */
const DocumentComments = ({ bodyEmpty }: { bodyEmpty: boolean }) => {
  const comments = useDocumentComments();
  if (!comments) return null;

  // The text is put in a moment after the body mounts. Images count: they carry no text.
  const { bodyElement } = comments.anchors;
  const settled =
    bodyEmpty ||
    !!bodyElement?.textContent?.trim() ||
    !!bodyElement?.querySelector('[data-lexical-decorator]');

  return (
    <>
      <CommentList comments={comments} settled={settled} />
      <OpenCard comments={comments} />
    </>
  );
};

export default DocumentComments;
