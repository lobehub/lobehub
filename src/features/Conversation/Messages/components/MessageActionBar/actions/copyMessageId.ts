import { copyToClipboard, toast } from '@lobehub/ui';
import { Braces } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { dataSelectors, useConversationStore } from '../../../../store';
import { defineAction } from '../defineAction';

/**
 * Copies this message's id — the handle for `lh` queries, eval cases and bug reports.
 *
 * For a multi-step reply that is always its last step, same as `copyOperationId`.
 */
export const copyMessageIdAction = defineAction({
  key: 'copyMessageId',
  useBuild: (ctx) => {
    const { t } = useTranslation('chat');
    const messageId = useConversationStore((s) => dataSelectors.getRowTail(ctx.id)(s).messageId);

    return useMemo(() => {
      if (!messageId) return null;
      return {
        handleClick: async () => {
          await copyToClipboard(messageId);
          toast.success(t('copySuccess', { ns: 'common' }));
        },
        icon: Braces,
        key: 'copyMessageId',
        label: t('messageAction.copyMessageId'),
      };
    }, [t, messageId]);
  },
});
