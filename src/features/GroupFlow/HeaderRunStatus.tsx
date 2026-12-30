import type { ConversationContext } from '@lobechat/types';
import { Flexbox, Tag, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import { FlowAvatars } from './FlowAvatar';
import { RunStatusTag } from './runStatus';
import { useGroupPanelStore } from './store';
import { useFlowRuns } from './useFlowRuns';

const styles = stylex.create({ clickable: { cursor: 'pointer' } });

/** Where the run stands; opens its timeline. */
export const RunStatusChip = memo<{ context: ConversationContext }>(({ context }) => {
  const { ready, t } = useTranslation('agentGroup');
  const { latest } = useFlowRuns(context);
  const openTab = useGroupPanelStore((s) => s.openTab);

  if (!ready || !latest || latest.status === 'completed') return null;

  return (
    <span
      data-testid={'flow-header-status'}
      role={'button'}
      tabIndex={0}
      onClick={() => openTab('timeline')}
      onKeyDown={(event) => {
        if (event.key === 'Enter') openTab('timeline');
      }}
      {...stylex.props(styles.clickable)}
    >
      {latest.status === 'running' && !latest.onlyStepId ? (
        <Tag color={'blue'}>
          {t('flow.run.position', {
            number: latest.currentIndex + 1,
            total: latest.steps.length,
          })}
        </Tag>
      ) : (
        <RunStatusTag run={latest} />
      )}
    </span>
  );
});

RunStatusChip.displayName = 'GroupRunStatusChip';

/** The topic's name and where its run stands. */
export const HeaderRunStatus = memo<{ context: ConversationContext }>(({ context }) => {
  const title = useChatStore((s) =>
    context.topicId ? topicSelectors.getTopicById(context.topicId)(s)?.title : undefined,
  );

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0, paddingInlineStart: 4 }}>
      {title && (
        <Text ellipsis weight={500}>
          {title}
        </Text>
      )}
      <RunStatusChip context={context} />
    </Flexbox>
  );
});

HeaderRunStatus.displayName = 'GroupHeaderRunStatus';

const MAX_AVATARS = 6;

/** The people of the group; opens who they are and what they do. */
export const HeaderMembers = memo<{ groupId: string }>(({ groupId }) => {
  const { t } = useTranslation('agentGroup');
  const agents = useAgentGroupStore(agentGroupByIdSelectors.groupAgents(groupId));
  const openSettings = useGroupPanelStore((s) => s.openSettings);

  return (
    <Flexbox
      horizontal
      align={'center'}
      aria-label={t('settings.title')}
      gap={4}
      role={'button'}
      tabIndex={0}
      onClick={openSettings}
      onKeyDown={(event) => event.key === 'Enter' && openSettings()}
      {...stylex.props(styles.clickable)}
    >
      <FlowAvatars
        agentIds={agents.slice(0, MAX_AVATARS).map((agent) => agent.id)}
        groupId={groupId}
      />
      {agents.length > MAX_AVATARS && (
        <Text fontSize={12} type={'secondary'}>
          +{agents.length - MAX_AVATARS}
        </Text>
      )}
    </Flexbox>
  );
});

HeaderMembers.displayName = 'GroupHeaderMembers';
