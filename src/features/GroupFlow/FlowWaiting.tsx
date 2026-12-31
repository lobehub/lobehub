import { memo, type ReactNode } from 'react';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import { useFlowRuns } from './useFlowRuns';

interface FlowWaitingProps {
  children: (waiting: boolean) => ReactNode;
  groupId: string;
  topicId: string;
}

/**
 * Whether a topic's run waits for the user. A run is read from the messages, so
 * a topic not opened since the page was loaded cannot tell. A component and not
 * a hook: a run at work ticks every second, and only this part draws again.
 */
const FlowWaiting = memo<FlowWaitingProps>(({ children, groupId, topicId }) => {
  const agentId = useAgentGroupStore(
    (s) => agentGroupByIdSelectors.groupById(groupId)(s)?.supervisorAgentId ?? '',
  );
  const { latest } = useFlowRuns({ agentId, groupId, scope: 'group', topicId });

  return children(latest?.status === 'waiting');
});

FlowWaiting.displayName = 'GroupFlowWaiting';

export default FlowWaiting;
