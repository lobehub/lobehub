'use client';

import { ARTBOARD_LIST_PATH, artboardPagePath } from '@lobechat/types';
import { memo, useLayoutEffect } from 'react';
import { useLocation, useParams } from 'react-router';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

/**
 * Artboards moved out of Docs onto their own page: `/resource/artboards/:id`
 * forwards to `/artboards/:id`, so links already handed out by replies and
 * the CLI keep working. A bare `/artboards` lands on the list in Docs. The
 * query string is carried along.
 */
const ArtboardLegacyPathRedirect = memo(() => {
  const { id } = useParams<{ id?: string }>();
  const { search } = useLocation();
  const navigate = useWorkspaceAwareNavigate();

  useLayoutEffect(() => {
    navigate(`${id ? artboardPagePath(id) : ARTBOARD_LIST_PATH}${search}`, { replace: true });
  }, [id, navigate, search]);

  return null;
});

ArtboardLegacyPathRedirect.displayName = 'ArtboardLegacyPathRedirect';

export default ArtboardLegacyPathRedirect;
