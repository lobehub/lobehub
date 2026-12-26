'use client';

import { lazy, Suspense, useEffect } from 'react';

import DelayedFallback from '@/components/Skeleton/Delayed';
import BoardSkeleton from '@/features/Artboard/Board/Skeleton';
import { useArtboard } from '@/features/Artboard/data/useArtboard';
import { artboardActions } from '@/features/Artboard/store';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import PortalHeader from '../components/Header';
import type { PortalImpl } from '../type';

// The board brings its canvas, comments and verify panels: load it only when a
// board is actually opened here.
const BoardView = lazy(() => import('@/features/Artboard/Board'));

/**
 * The board draws its own header with a close button, while it loads and after.
 * When it never loads (deleted, no access, a failed read) the portal's own
 * header keeps the panel closable.
 */
const Header = ({ onClose }: { onClose?: () => void }) => {
  const artboardId = useChatStore(chatPortalSelectors.artboardId);
  const { data, isLoading } = useArtboard(artboardId);
  if (data || isLoading) return null;
  return <PortalHeader title={null} onClose={onClose} />;
};
const Title = () => null;

const Body = () => {
  const artboardId = useChatStore(chatPortalSelectors.artboardId);
  const close = useChatStore((s) => s.popPortalView);
  // The board belongs to another conversation, so the composer beside it is
  // not its own: like the artboard page and the Works modal, quotes and the
  // finalize announcement go to the board's conversation, which the header
  // links to.
  useEffect(() => {
    artboardActions.setGallery(true);
    return () => artboardActions.setGallery(false);
  }, []);
  if (!artboardId) return null;

  return (
    <Suspense
      fallback={
        <DelayedFallback>
          <BoardSkeleton onClose={close} />
        </DelayedFallback>
      }
    >
      <BoardView artboardId={artboardId} key={artboardId} onClose={close} />
    </Suspense>
  );
};

/**
 * An artboard beside a surface that has no working sidebar to dock it in — a
 * Channel, or an agent conversation the board does not belong to.
 */
export const Artboard: PortalImpl = { Body, Header, Title };
