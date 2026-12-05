'use client';

import { Flexbox } from '@lobehub/ui';
import { useEffect } from 'react';
import urlJoin from 'url-join';

import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import ExecutionReadinessBanner from '@/features/ExecutionTargetPicker/ExecutionReadinessBanner';
import NavHeader from '@/features/NavHeader';
import { useResourceAccess } from '@/features/ResourcePermission/useResourceAccess';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import {
  featureFlagsSelectors,
  serverConfigSelectors,
  useServerConfigStore,
} from '@/store/serverConfig';

import { TriggerList } from './TriggerList';

/**
 * Unified Triggers surface for a single Agent (`/agent/:aid/triggers`):
 * visible to any member who can see the agent; creating/editing webhooks requires edit access.
 */
export const AgentTriggers = ({ agentId }: { agentId: string }) => {
  const navigate = useWorkspaceAwareNavigate();
  const enabled = useServerConfigStore(serverConfigSelectors.enableWebhook);
  const configLoaded = useServerConfigStore((s) => s.serverConfigLoaded);
  const { isAgentEditable } = useServerConfigStore(featureFlagsSelectors);
  const { allowed: canEditContent } = usePermission('edit_own_content');
  const { canEditResource, isAccessResolved } = useResourceAccess('agent', agentId);

  const canCreate = !!isAgentEditable && isAccessResolved && canEditContent && canEditResource;
  const unavailable = configLoaded && !enabled;

  useEffect(() => {
    if (unavailable) navigate(urlJoin('/agent', agentId, 'profile'), { replace: true });
  }, [agentId, navigate, unavailable]);

  if (unavailable) return null;

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        left={<AgentBreadcrumb agentId={agentId} />}
        style={{ position: 'relative' }}
        styles={{
          center: AGENT_PROFILE_TABS_CENTER_STYLE,
          left: { minWidth: 0, paddingInlineStart: 8 },
        }}
      >
        <AgentProfileTabs active={'triggers'} agentId={agentId} />
      </NavHeader>
      <Flexbox flex={1} style={{ overflowY: 'auto' }} width={'100%'}>
        <WideScreenContainer>
          <Flexbox gap={16} paddingBlock={16}>
            <ExecutionReadinessBanner agentId={agentId} />
            <TriggerList agentId={agentId} canCreate={canCreate} key={agentId} />
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
};
