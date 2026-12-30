'use client';

import { Flexbox } from '@lobehub/ui';
import { ChatHeader } from '@lobehub/ui/mobile';
import { memo, useState } from 'react';

import TopicCommentButton from '@/features/TopicComment/TopicCommentButton';
import TopicEngineSwitcher from '@/features/TopicEngine';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import ShareButton from '@/routes/(main)/agent/features/Conversation/Header/ShareButton';
import { useChatStore } from '@/store/chat';

import CharacterCardLink from './CharacterCardLink';
import ChatHeaderTitle from './ChatHeaderTitle';

const MobileHeader = memo(() => {
  const router = useQueryRoute();
  const [open, setOpen] = useState(false);
  const [agentId, topicId] = useChatStore((s) => [s.activeAgentId, s.activeTopicId]);

  return (
    <ChatHeader
      showBackButton
      center={<ChatHeaderTitle />}
      left={<CharacterCardLink />}
      right={
        <Flexbox horizontal align={'center'} gap={4}>
          <TopicEngineSwitcher agentId={agentId} topicId={topicId} />
          <TopicCommentButton mobile />
          <ShareButton mobile open={open} setOpen={setOpen} />
        </Flexbox>
      }
      onBackClick={() =>
        // `/agent` index redirects to `..` (mobile home / session list), preserving
        // workspace scope; the old `?session=` query was never read by the target.
        router.push('/agent', { replace: true })
      }
      style={{ width: '100%' }}
      // The buttons keep their width, and a long title is cut instead.
      styles={{
        center: { flex: '0 1 auto', minWidth: 0, paddingInline: 8 },
        left: { flex: '1 0 auto' },
        right: { flex: '1 0 auto' },
      }}
    />
  );
});

export default MobileHeader;
