'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import Avatar from '@/components/Avatar';
import { DEFAULT_INBOX_AVATAR } from '@/const/index';
import { conversationSelectors, useConversationStore } from '@/features/Conversation';
import SuggestQuestions from '@/features/SuggestQuestions';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { useDensity } from '@/styles/density';

const AgentBuilderWelcome = memo(() => {
  const { t } = useTranslation('chat');
  const agentId = useConversationStore(conversationSelectors.agentId);
  const agent = useAgentStore(agentByIdSelectors.getAgentConfigById(agentId));
  const { compact, tokens } = useDensity();

  return (
    <>
      <Flexbox flex={1} />
      <Flexbox
        gap={tokens.spaceBase}
        width={'100%'}
        style={{
          paddingBottom: tokens.spaceXl,
        }}
      >
        <Avatar
          avatar={agent?.avatar || DEFAULT_INBOX_AVATAR}
          shape={'square'}
          size={compact ? 64 : 78}
        />
        <Text fontSize={tokens.headingFontSize} weight={'bold'}>
          {t('pageCopilot.title')}
        </Text>
        <SuggestQuestions count={3} mode="write" />
      </Flexbox>
    </>
  );
});

export default AgentBuilderWelcome;
