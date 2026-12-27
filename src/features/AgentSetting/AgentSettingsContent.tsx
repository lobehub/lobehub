import { type ReactNode } from 'react';
import { memo } from 'react';

import { useAgentStore } from '@/store/agent';
import { agentSelectors, builtinAgentSelectors } from '@/store/agent/selectors';
import { ChatSettingsTabs } from '@/store/global/initialState';
import { useUserStore } from '@/store/user';
import { labPreferSelectors } from '@/store/user/selectors';

import AgentConnectors from './AgentConnectors';
import AgentGraphRuntime from './AgentGraphRuntime';
import AgentOpening from './AgentOpening';
import AgentSpeaking from './AgentSpeaking';

export interface AgentSettingsContentProps {
  loadingSkeleton: ReactNode;
  tab: ChatSettingsTabs;
}

const AgentSettingsContent = memo<AgentSettingsContentProps>(({ tab, loadingSkeleton }) => {
  const loading = useAgentStore(agentSelectors.isAgentConfigLoading);
  const isInbox = useAgentStore(builtinAgentSelectors.isInboxAgent);
  const enableAgentGraphConfigLab = useUserStore(labPreferSelectors.enableAgentGraphConfig);

  if (loading) return loadingSkeleton;

  return (
    <>
      {tab === ChatSettingsTabs.Opening && <AgentOpening />}
      {tab === ChatSettingsTabs.Speaking && (
        <>
          <AgentSpeaking />
          {!isInbox && <AgentOpening />}
        </>
      )}
      {enableAgentGraphConfigLab && tab === ChatSettingsTabs.Graph && <AgentGraphRuntime />}
      {tab === ChatSettingsTabs.Connector && <AgentConnectors />}
    </>
  );
});

export default AgentSettingsContent;
