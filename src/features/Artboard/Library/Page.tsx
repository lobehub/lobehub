'use client';

import { ARTBOARD_BOARD_PARAM, ARTBOARD_LIST_PATH } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { memo, useEffect, useLayoutEffect } from 'react';
import { useParams, useSearchParams } from 'react-router';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import BoardView from '../Board';
import { PlaceStorageProvider } from '../Canvas/PlaceStorage';
import { artboardActions } from '../store';
import { usePagePlaceStorage } from './usePagePlaceStorage';

/** An artboard's own page (`/artboards/:id`): the link a reply or the CLI hands out. */
const ArtboardPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const boardId = params.get(ARTBOARD_BOARD_PARAM);
  const navigate = useWorkspaceAwareNavigate();
  const storage = usePagePlaceStorage(id);
  // Before the board binds, which happens in an effect and opens the remembered page.
  useLayoutEffect(() => {
    const page = storage.read()?.page;
    if (id && page) artboardActions.restorePage(id, page);
  }, [id, storage]);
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
      <PlaceStorageProvider value={storage}>
        <BoardView artboardId={id} onClose={() => navigate(ARTBOARD_LIST_PATH)} />
      </PlaceStorageProvider>
    </Flexbox>
  );
});

ArtboardPage.displayName = 'ArtboardPage';

export default ArtboardPage;
