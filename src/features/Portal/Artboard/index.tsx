'use client';

import { lazy, Suspense } from 'react';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import type { PortalImpl } from '../type';

// The board brings its canvas, comments and verify panels: load it only when a
// board is actually opened here.
const BoardView = lazy(() => import('@/features/Artboard/Board'));

/** The board draws its own header (title, modes, share, close). */
const Header = () => null;
const Title = () => null;

const Body = () => {
  const artboardId = useChatStore(chatPortalSelectors.artboardId);
  const close = useChatStore((s) => s.popPortalView);
  if (!artboardId) return null;

  return (
    <Suspense fallback={null}>
      <BoardView artboardId={artboardId} key={artboardId} onClose={close} />
    </Suspense>
  );
};

/**
 * An artboard beside a surface that has no working sidebar to dock it in — a
 * Channel, or an agent conversation the board does not belong to.
 */
export const Artboard: PortalImpl = { Body, Header, Title };
