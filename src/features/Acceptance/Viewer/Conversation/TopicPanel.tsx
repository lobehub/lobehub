'use client';

import { ActionIcon, cssVar, Flexbox, Text } from '@lobehub/ui';
import { PanelRightClose } from 'lucide-react';
import { lazy, memo, Suspense } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import DeferredFallback from '../DeferredFallback';
import type { OriginTopicPanelProps } from './originConversation';

// The conversation body pulls in the whole chat stack; keep it out of the
// acceptance first paint and fetch it only when the rail is actually opened.
const TopicChatDrawerBody = lazy(() =>
  import('@/features/AgentTasks/AgentTaskDetail/TopicChatDrawer').then((m) => ({
    default: m.TopicChatDrawerBody,
  })),
);

/**
 * The origin conversation rendered in the acceptance workspace's existing
 * right rail. It deliberately reuses the drawer's conversation body without
 * mounting the floating drawer chrome.
 */
const TopicPanel = memo<OriginTopicPanelProps>(
  ({ agentAvatar, agentBackgroundColor, agentId, onCollapse, title, topicId }) => {
    const { t } = useTranslation('verify');

    return (
      <Flexbox
        height={'100%'}
        style={{ background: cssVar.colorBgContainer, minHeight: 0, overflow: 'hidden' }}
      >
        <Flexbox
          horizontal
          align={'center'}
          gap={8}
          paddingBlock={12}
          paddingInline={12}
          style={{ borderBlockEnd: `1px solid ${cssVar.colorBorderSecondary}`, flexShrink: 0 }}
        >
          <AgentAvatar
            agentId={agentId}
            avatar={agentAvatar}
            background={agentBackgroundColor ?? undefined}
            size={20}
          />
          <Text ellipsis strong style={{ flex: 1, minWidth: 0, fontSize: 14 }}>
            {title}
          </Text>
          <ActionIcon
            icon={PanelRightClose}
            size={'small'}
            title={t('acceptance.ledger.collapse')}
            onClick={onCollapse}
          />
        </Flexbox>
        <Flexbox flex={1} style={{ minHeight: 0, overflow: 'hidden' }}>
          <Suspense fallback={<DeferredFallback />}>
            <TopicChatDrawerBody
              defaultInputExpanded
              disableInputCollapse
              agentId={agentId}
              topicId={topicId}
            />
          </Suspense>
        </Flexbox>
      </Flexbox>
    );
  },
);

TopicPanel.displayName = 'TopicPanel';

export default TopicPanel;
