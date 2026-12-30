import type { ArtboardItem } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import {
  type BoardMessage,
  type BoardSendStatus,
  sendToBoardConversation,
} from '../data/boardConversation';

/**
 * Tells the person what became of a message to the board's Agent. A Channel post lands where they
 * are not looking, so it is confirmed; a failed send can be sent again with the same request key.
 */
export const useBoardNotice = (artboard: Pick<ArtboardItem, 'id' | 'topicId'>) => {
  const { t } = useTranslation('project');

  const report = (status: BoardSendStatus, outgoing: BoardMessage, failedTitle: string) => {
    if (status === 'channel') toast.success(t('artboard.notify.sent'));
    if (status === 'messageFailed')
      toast.error({
        actions: [
          { label: t('artboard.submit.resend'), onClick: () => void resend(outgoing, failedTitle) },
        ],
        title: failedTitle,
      });
  };

  const resend = (outgoing: BoardMessage, failedTitle: string) =>
    sendToBoardConversation(artboard, outgoing)
      .then((status) => report(status, outgoing, failedTitle))
      .catch(() => report('messageFailed', outgoing, failedTitle));

  return report;
};
