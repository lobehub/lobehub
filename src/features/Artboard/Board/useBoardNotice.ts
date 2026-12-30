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
 * are not looking, so it is confirmed. A failure stays on screen until it is sent again or closed,
 * and the result of sending it again replaces it; the same request key keeps it from landing twice.
 */
export const useBoardNotice = (artboard: Pick<ArtboardItem, 'id' | 'topicId'>) => {
  const { t } = useTranslation('project');

  const report = (status: BoardSendStatus, outgoing: BoardMessage, failedTitle: string) => {
    const id = `artboard-notice:${outgoing.requestKey}`;
    if (status === 'channel') toast.success({ id, title: t('artboard.notify.sent') });
    if (status === 'messageFailed')
      toast.error({
        actions: [
          { label: t('artboard.submit.resend'), onClick: () => resend(outgoing, failedTitle) },
        ],
        duration: 0,
        id,
        title: failedTitle,
      });
  };

  // Sent again from the failure itself, a delivery anywhere replaces it with the confirmation.
  const resend = (outgoing: BoardMessage, failedTitle: string) =>
    sendToBoardConversation(artboard, outgoing)
      .then((status) => report(status === 'sent' ? 'channel' : status, outgoing, failedTitle))
      .catch(() => report('messageFailed', outgoing, failedTitle));

  return report;
};
