import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useEffect } from 'react';
import { createPortal } from 'react-dom';

import BoardView from '.';
import type { BoardLeave } from './States';

const styles = stylex.create({
  overlay: {
    backgroundColor: cssVar.colorBgLayout,
    display: 'flex',
    flexDirection: 'column',
    inset: 0,
    position: 'fixed',
    zIndex: 100,
  },
});

interface ArtboardFullscreenProps {
  artboardId: string;
  /** Where the reader goes once the board is gone, so the full-window view never strands them. */
  leave?: BoardLeave;
  onClose: () => void;
}

export const ArtboardFullscreen = ({ artboardId, leave, onClose }: ArtboardFullscreenProps) => {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div {...stylex.props(styles.overlay)}>
      <BoardView artboardId={artboardId} leave={leave} onExitFullscreen={onClose} />
    </div>,
    document.body,
  );
};
