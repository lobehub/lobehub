import { ActionIcon, cssVar, Flexbox } from '@lobehub/ui';
import { ChatHeader } from '@lobehub/ui/mobile';
import { ChevronDown, PanelRightIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { MOBILE_HEADER_ICON_SIZE } from '@/const/layoutTokens';
import { RunStatusChip } from '@/features/GroupFlow/HeaderRunStatus';
import { useGroupPanelStore } from '@/features/GroupFlow/store';
import { useFetchActiveTopicDetail } from '@/hooks/useFetchActiveTopicDetail';
import { useFetchChatTopics } from '@/hooks/useFetchChatTopics';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import ShareButton from '@/routes/(main)/group/features/Conversation/Header/ShareButton';
import { useGroupContext } from '@/routes/(main)/group/features/Conversation/useGroupContext';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';

// Plain spans: `Text` and a full-size icon button made the two lines taller than
// the header, which pushed the name against the top edge of the screen.
const ELLIPSIS = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;

export const MobileGroupHeader = () => {
  const { t } = useTranslation(['chat', 'topic', 'agentGroup']);
  const context = useGroupContext();
  const togglePanel = useGroupPanelStore((s) => s.toggle);
  const { gid } = useParams<{ gid: string }>();
  const router = useQueryRoute();
  const [open, setOpen] = useState(false);
  const title = useAgentGroupStore((s) => (gid ? s.groupMap[gid]?.title : undefined));
  const topic = useChatStore(topicSelectors.currentActiveTopic);
  const toggleMobileTopic = useGlobalStore((s) => s.toggleMobileTopic);

  useFetchChatTopics();
  useFetchActiveTopicDetail();

  return (
    <ChatHeader
      showBackButton
      right={
        <>
          <ActionIcon
            icon={PanelRightIcon}
            size={MOBILE_HEADER_ICON_SIZE}
            aria-label={t('panel.open', { ns: 'agentGroup' })}
            title={t('panel.open', { ns: 'agentGroup' })}
            onClick={togglePanel}
          />
          <ShareButton mobile open={open} setOpen={setOpen} />
        </>
      }
      style={{ width: '100%' }}
      center={
        <ChatHeader.Title
          desc={
            <Flexbox horizontal align={'center'} gap={4} onClick={() => toggleMobileTopic(true)}>
              <span style={{ ...ELLIPSIS, maxWidth: '40vw' }}>
                {topic?.title || t('title', { ns: 'topic' })}
              </span>
              <ActionIcon
                active
                aria-label={t('title', { ns: 'topic' })}
                icon={ChevronDown}
                size={{ blockSize: 14, borderRadius: '50%', size: 12 }}
                style={{
                  background: cssVar.colorFillSecondary,
                  color: cssVar.colorTextDescription,
                }}
              />
              <span onClick={(event) => event.stopPropagation()}>
                <RunStatusChip context={context} />
              </span>
            </Flexbox>
          }
          title={
            <div style={{ ...ELLIPSIS, maxWidth: '60vw' }} onClick={() => toggleMobileTopic(true)}>
              {title || t('untitledGroup')}
            </div>
          }
        />
      }
      onBackClick={() => router.push('/group', { replace: true })}
    />
  );
};
