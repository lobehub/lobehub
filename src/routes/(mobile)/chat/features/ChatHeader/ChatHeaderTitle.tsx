import { DEFAULT_INBOX_TITLE } from '@lobechat/const';
import { ActionIcon, cssVar, Flexbox } from '@lobehub/ui';
import { ChatHeader } from '@lobehub/ui/mobile';
import { ChevronDown } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchActiveTopicDetail } from '@/hooks/useFetchActiveTopicDetail';
import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';

const ChatHeaderTitle = memo(() => {
  const { t } = useTranslation(['chat', 'topic']);
  const toggleConfig = useGlobalStore((s) => s.toggleMobileTopic);
  const [topicCount, topic] = useChatStore((s) => [
    topicSelectors.currentTopicCount(s),
    topicSelectors.currentActiveTopic(s),
  ]);
  const isInbox = useAgentStore(builtinAgentSelectors.isInboxAgent);
  const title = useAgentStore(agentSelectors.currentAgentDisplayName);

  // Archived topics fall out of the sidebar list fetch — pull their detail by
  // id so the title doesn't degrade to the "new topic" placeholder.
  useFetchActiveTopicDetail();

  const displayTitle = isInbox ? title || DEFAULT_INBOX_TITLE : title;

  return (
    <ChatHeader.Title
      desc={
        // A column that may shrink to nothing lets the whole header shrink the title.
        <Flexbox
          align={'center'}
          gap={4}
          style={{ display: 'grid', gridTemplateColumns: 'minmax(0, max-content) auto' }}
          onClick={() => toggleConfig()}
        >
          <span
            style={{
              maxWidth: '60vw',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {topic?.title || t('title', { ns: 'topic' })}
          </span>
          <ActionIcon
            active
            icon={ChevronDown}
            size={{ blockSize: 14, borderRadius: '50%', size: 12 }}
            style={{
              background: cssVar.colorFillSecondary,
              color: cssVar.colorTextDescription,
            }}
          />
        </Flexbox>
      }
      title={
        <div
          style={{ display: 'grid', gridTemplateColumns: 'minmax(0, max-content)' }}
          onClick={() => toggleConfig()}
        >
          <span
            style={{
              marginRight: '8px',
              maxWidth: '64vw',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {displayTitle}
            {topicCount > 0 ? ` (${topicCount})` : ''}
          </span>
        </div>
      }
    />
  );
});

export default ChatHeaderTitle;
