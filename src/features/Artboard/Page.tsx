'use client';

import { Flexbox } from '@lobehub/ui';
import { memo, useEffect } from 'react';
import { Navigate, useParams } from 'react-router';

import { getProjectHomePath } from '@/features/Projects/Layout/navigation';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import BoardView from './Board';
import { artboardActions } from './store';
import { useArtboardFeature } from './useArtboardFeature';

/**
 * `/project/:projectId/artboard/:artboardId`: the board as a page of its
 * project, so a link to it can be passed around the workspace. Shown like the
 * Works modal (it offers to open its conversation); closing leaves for the
 * project home.
 */
const ArtboardPage = memo(() => {
  const { artboardId, projectId } = useParams<{ artboardId: string; projectId: string }>();
  const { enabled, ready } = useArtboardFeature();
  const navigate = useWorkspaceAwareNavigate();

  useEffect(() => {
    artboardActions.setGallery(true);
    return () => artboardActions.setGallery(false);
  }, []);

  if (!ready) return null;
  if (!enabled || !artboardId || !projectId) return <Navigate replace to={'..'} />;

  return (
    <Flexbox flex={1} height={'100%'} style={{ minHeight: 0, minWidth: 0 }}>
      <BoardView artboardId={artboardId} onClose={() => navigate(getProjectHomePath(projectId))} />
    </Flexbox>
  );
});

ArtboardPage.displayName = 'ArtboardPage';

export default ArtboardPage;
