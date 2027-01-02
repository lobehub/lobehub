import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { submitBoardBatch } from '../data/submitBatch';
import { mutateArtboard } from '../data/useArtboard';
import type { BoardModel } from '../model';
import { useBoardNotice } from './useBoardNotice';

export const useSubmitBatch = (board: BoardModel) => {
  const { t } = useTranslation('project');
  const report = useBoardNotice(board.artboard);

  return async (roundIds: string[]) => {
    try {
      const { outgoing, status } = await submitBoardBatch(board, roundIds);
      if (status === 'noConversation') toast.info(t('artboard.submit.noConversation'));
      else if (status !== 'nothing') report(status, outgoing, t('artboard.submit.messageFailed'));
    } catch (error) {
      void mutateArtboard(board.artboard.id);
      toast.error({ description: (error as Error).message, title: t('artboard.submit.failed') });
    }
  };
};
