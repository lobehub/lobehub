'use client';

import { DEFAULT_INBOX_TITLE } from '@lobechat/const';
import { Flexbox, Markdown, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import React, { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useConversationStore } from '@/features/Conversation';
import ToolAuthAlert from '@/features/Conversation/AgentWelcome/ToolAuthAlert';
import FlowWelcome from '@/features/GroupFlow/FlowWelcome';
import { useIsMobile } from '@/hooks/useIsMobile';
import SupervisorAvatar from '@/routes/(main)/group/features/GroupAvatar';
import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { agentGroupSelectors, useAgentGroupStore } from '@/store/agentGroup';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import OpeningQuestions from './OpeningQuestions';

const InboxWelcome = memo(() => {
  const { t } = useTranslation(['welcome', 'chat']);
  const mobile = useIsMobile();
  const isInbox = useAgentStore(builtinAgentSelectors.isInboxAgent);
  const fontSize = useUserStore(userGeneralSettingsSelectors.fontSize);
  const meta = useAgentStore(agentSelectors.currentAgentMeta, isEqual);
  const context = useConversationStore((s) => s.context);
  const groupId = context.groupId;
  const [groupMeta] = useAgentGroupStore((s) => [
    agentGroupSelectors.getGroupMeta(groupId ?? '')(s),
  ]);

  const leader = useAgentGroupStore((s) =>
    agentGroupSelectors
      .getGroupById(groupId ?? '')(s)
      ?.agents.find((agent) => agent.isSupervisor),
  );

  // Use group config for opening message and questions
  const groupOpeningMessage = useAgentGroupStore((s) =>
    agentGroupSelectors.getGroupOpeningMessage(groupId ?? '')(s),
  );
  const groupOpeningQuestions = useAgentGroupStore(
    (s) => agentGroupSelectors.getGroupOpeningQuestions(groupId ?? '')(s),
    isEqual,
  );

  const agentSystemRoleMsg = t('agentDefaultMessageWithSystemRole', {
    // The built-in leader has no name of its own.
    name: leader?.virtual
      ? t('groupSidebar.leader.system', { ns: 'chat' })
      : meta.name || meta.title || t('defaultAgent', { ns: 'chat' }),
    ns: 'chat',
  });

  // Get agent opening message and questions (always call hooks)
  const agentOpeningMessage = useAgentStore(agentSelectors.openingMessage);
  const agentOpeningQuestions = useAgentStore(agentSelectors.openingQuestions, isEqual);

  // Prefer group opening message/questions over agent's
  const openingMessage = groupOpeningMessage || agentOpeningMessage;
  const openingQuestions =
    groupOpeningQuestions.length > 0 ? groupOpeningQuestions : agentOpeningQuestions;

  const message = useMemo(() => {
    if (openingMessage) return openingMessage;
    return agentSystemRoleMsg;
  }, [openingMessage, agentSystemRoleMsg]);

  const displayTitle = groupMeta.title;

  return (
    <>
      <Flexbox flex={1} />
      <Flexbox
        gap={12}
        width={'100%'}
        style={{
          paddingBottom: 'max(10vh, 32px)',
        }}
      >
        <SupervisorAvatar size={78} />
        <Text fontSize={32} weight={'bold'}>
          {displayTitle}
        </Text>
        <Flexbox width={'min(100%, 640px)'}>
          <Markdown fontSize={fontSize} variant={'chat'}>
            {isInbox
              ? t('guide.defaultMessageWithoutCreate', { appName: DEFAULT_INBOX_TITLE })
              : message}
          </Markdown>
        </Flexbox>
        {groupId && <FlowWelcome context={context} />}
        {openingQuestions.length > 0 && (
          <OpeningQuestions mobile={mobile} questions={openingQuestions} />
        )}
        <ToolAuthAlert />
      </Flexbox>
    </>
  );
});

export default InboxWelcome;
