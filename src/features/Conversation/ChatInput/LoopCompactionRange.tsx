import type { ConversationContext, LoopManualCompaction } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import { LOCATE_MESSAGE_PARAM } from '../ChatList/hooks/useMessageDeepLink';
import { useConversationStore } from '../store';

export const LoopCompactionRange = ({
  context,
  range,
  onClose,
}: {
  context: ConversationContext;
  range: LoopManualCompaction;
  onClose: () => void;
}) => {
  const { t } = useTranslation('chat');
  const location = useLocation();
  const navigate = useNavigate();
  const scrollToMessage = useConversationStore((s) => s.scrollToMessage);
  const locate = (id: string) => {
    onClose();
    // Embedded surfaces have their own virtual list, separate from the main
    // route. A main conversation can page in older rows via its deep link.
    if (context.isolatedTopic || context.documentId || context.threadId) {
      scrollToMessage(id, { align: 'center', smooth: false });
      return;
    }
    const search = new URLSearchParams(location.search);
    search.set(LOCATE_MESSAGE_PARAM, id);
    void navigate({ pathname: location.pathname, search: search.toString() }, { replace: true });
  };
  return (
    <Flexbox gap={4}>
      <Text weight={600}>{t('loop.compact.title')}</Text>
      <Text type={'secondary'}>
        {t('loop.compact.range', {
          after: range.afterTokens.toLocaleString(),
          before: range.beforeTokens.toLocaleString(),
          count: range.messageCount,
        })}
      </Text>
      <Flexbox horizontal gap={8} wrap={'wrap'}>
        <Button size={'small'} onClick={() => locate(range.firstMessageId)}>
          {t('loop.compact.first')}
        </Button>
        {range.lastMessageId !== range.firstMessageId && (
          <Button size={'small'} onClick={() => locate(range.lastMessageId)}>
            {t('loop.compact.last')}
          </Button>
        )}
      </Flexbox>
    </Flexbox>
  );
};
