'use client';

import { ARTBOARD_BOARD_PARAM, ARTBOARD_LIST_PATH } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { memo, useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import BoardView from '../Board';
import { artboardActions } from '../store';

/** An artboard's own page (`/artboards/:id`): the link a reply or the CLI hands out. */
const ArtboardPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const boardId = params.get(ARTBOARD_BOARD_PARAM);
  const navigate = useWorkspaceAwareNavigate();
  // Like the Works modal, the page has no chat input beside it: quotes and
  // announcements go to the board's own conversation, which the header links.
  useEffect(() => {
    artboardActions.setGallery(true);
    return () => artboardActions.setGallery(false);
  }, []);
  useEffect(() => {
    if (id && boardId) artboardActions.requestBoard(id, boardId);
  }, [boardId, id]);
  if (!id) return null;

  return (
    <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
      <BoardView artboardId={id} onClose={() => navigate(ARTBOARD_LIST_PATH)} />
    </Flexbox>
  );
});

ArtboardPage.displayName = 'ArtboardPage';

export default ArtboardPage;
