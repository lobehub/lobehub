import { agentDisplayName } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/features/User/UserAvatar';
import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

/** Stands for the user in a list of people who do a step. */
export const FLOW_USER_ID = 'user';

export const useFlowPersonName = (groupId?: string) => {
  const { t } = useTranslation(['agentGroup', 'common']);
  const agents = useAgentGroupStore(agentGroupByIdSelectors.groupAgents(groupId ?? ''), isEqual);

  return (agentId: string): string => {
    if (agentId === FLOW_USER_ID) return t('flow.people.you');
    const agent = agents.find((item) => item.id === agentId);
    if (!agent) return t('flow.people.gone');
    // The built-in leader has no name of its own.
    if (agent.isSupervisor && agent.virtual) return t('leader.system.title');
    return agentDisplayName(agent, t('defaultSession', { ns: 'common' }));
  };
};

interface FlowAvatarProps {
  agentId: string;
  /** Its character moves while the agent works. */
  animated?: boolean;
  groupId?: string;
  size?: number;
}

/** Avatar of a member, the leader or the user, whoever does the step. */
const FlowAvatar = memo<FlowAvatarProps>(({ agentId, animated, groupId, size = 20 }) => {
  const agent = useAgentGroupStore(
    agentGroupByIdSelectors.agentByIdFromGroup(groupId ?? '', agentId),
  );
  const getName = useFlowPersonName(groupId);

  if (agentId === FLOW_USER_ID) return <UserAvatar size={size} />;

  return (
    <AgentAvatar
      agentId={agentId}
      animated={animated}
      avatar={agent?.avatar}
      background={agent?.backgroundColor ?? undefined}
      name={getName(agentId)}
      shape={'circle'}
      size={size}
      style={{ flex: 'none' }}
    />
  );
});

FlowAvatar.displayName = 'FlowAvatar';

export const FlowAvatars = memo<{ agentIds: string[]; groupId?: string; size?: number }>(
  ({ agentIds, groupId, size }) => (
    <Flexbox horizontal align={'center'} flex={'none'} gap={4}>
      {agentIds.map((agentId) => (
        <FlowAvatar agentId={agentId} groupId={groupId} key={agentId} size={size} />
      ))}
    </Flexbox>
  ),
);

FlowAvatars.displayName = 'FlowAvatars';

export default FlowAvatar;
