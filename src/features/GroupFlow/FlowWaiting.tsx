import { memo, type ReactNode } from 'react';

import { useAgentGroupStore } from '@/store/agentGroup';
import { agentGroupByIdSelectors } from '@/store/agentGroup/selectors';

import { useFlowRuns } from './useFlowRuns';

interface FlowWaitingProps {
  /** `approval`: the run goes on, but a member stands still until it may use a tool. */
  children: (waiting?: 'approval' | 'hold') => ReactNode;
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

  return children(
    latest?.awaitsApproval ? 'approval' : latest?.status === 'waiting' ? 'hold' : undefined,
  );
});

FlowWaiting.displayName = 'GroupFlowWaiting';

export default FlowWaiting;
