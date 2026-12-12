'use client';

import { useParams } from 'react-router';

import AgentInbox from '@/features/AgentInbox';
import ResourceConfigAccessGate from '@/features/ResourcePermission/ResourceConfigAccessGate';
import { usePermission } from '@/hooks/usePermission';

const AgentInboxPage = () => {
  const { aid } = useParams<{ aid?: string }>();
  const { allowed: canEdit } = usePermission('edit_own_content');

  return (
    <ResourceConfigAccessGate
      redirectPath={`/agent/${aid ?? ''}`}
      resourceId={aid}
      resourceType="agent"
    >
      {aid && <AgentInbox agentId={aid} disabled={!canEdit} />}
    </ResourceConfigAccessGate>
  );
};

export default AgentInboxPage;
