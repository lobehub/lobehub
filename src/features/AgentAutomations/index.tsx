'use client';

import { Flexbox } from '@lobehub/ui';

import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import AutomationList from '@/features/Automations/AutomationList';
import ExecutionReadinessBanner from '@/features/ExecutionTargetPicker/ExecutionReadinessBanner';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';

/**
 * What wakes this agent without the user: the same list as Settings → Automations, narrowed to
 * the agent. Agents create these in conversation, so the page has no create action.
 */
const AgentAutomations = ({ agentId }: { agentId: string }) => {
  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        left={<AgentBreadcrumb agentId={agentId} />}
        // `relative` anchors the absolutely-centered switcher below.
        style={{ position: 'relative' }}
        styles={{
          center: AGENT_PROFILE_TABS_CENTER_STYLE,
          left: { minWidth: 0, paddingInlineStart: 8 },
        }}
      >
        <AgentProfileTabs active={'automations'} agentId={agentId} />
      </NavHeader>
      <Flexbox flex={1} style={{ overflowY: 'auto' }} width={'100%'}>
        <WideScreenContainer>
          <Flexbox gap={16} paddingBlock={16}>
            <ExecutionReadinessBanner agentId={agentId} />
            <AutomationList agentId={agentId} key={agentId} />
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};

export default AgentAutomations;
