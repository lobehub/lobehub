import { toast } from '@lobehub/ui';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { useBoard } from '../BoardContext';
import { artboardActions, useArtboardStore } from '../store';

/**
 * Goes to the board a link asked for once its artboard is on screen. A board the
 * copy on screen does not have counts as gone only after that copy is up to date.
 */
export const useRequestedBoard = (refreshing: boolean) => {
  const { t } = useTranslation('project');
  const board = useBoard();
  const { id } = board.artboard;
  const requestedId = useArtboardStore((s) =>
    s.boardId === id && s.requested?.artboardId === id ? s.requested.boardId : null,
  );
  const target = requestedId ? board.boardById[requestedId] : undefined;

  useEffect(() => {
    if (!requestedId) return;
    if (target) {
      artboardActions.settleRequest();
      artboardActions.goTo({ id: target.id, kind: 'item', pageId: target.pageId });
      return;
    }
    if (refreshing) return;
    artboardActions.settleRequest();
    toast.info(t('artboard.board.notFound'));
  }, [refreshing, requestedId, t, target]);
};
