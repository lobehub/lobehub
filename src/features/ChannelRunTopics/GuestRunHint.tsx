import { CHANNEL_URL } from '@lobechat/const';
import type { ChannelRunTopicSource } from '@lobechat/types';
import { Button, Center, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

/** Closes a guest's run, which has no composer: whose conversation it is, and where to answer. */
const GuestRunHint = memo<{ run: ChannelRunTopicSource }>(({ run }) => {
  const { t } = useTranslation('topic');
  const navigate = useWorkspaceAwareNavigate();
  const { channel, requester, thread } = run;

  return (
    <Center horizontal gap={4} paddingBlock={6} paddingInline={16} wrap={'wrap'}>
      <Text fontSize={12} type={'secondary'}>
        {t('channelRunTopics.guestHint', {
          name: requester?.name || t('channelRunTopics.unknownRequester'),
        })}
      </Text>
      <Button
        size={'small'}
        type={'text'}
        onClick={() => navigate(CHANNEL_URL(channel.id, thread?.id, channel.projectId))}
      >
        {t('channelRunTopics.openChannel')}
      </Button>
    </Center>
  );
});

GuestRunHint.displayName = 'GuestRunHint';

export default GuestRunHint;
