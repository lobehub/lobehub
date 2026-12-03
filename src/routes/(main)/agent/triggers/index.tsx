'use client';

import { useParams } from 'react-router';

import { AgentTriggers } from '@/features/Triggers/AgentTriggers';

const AgentTriggersPage = () => {
  const { aid } = useParams<{ aid?: string }>();

  return aid ? <AgentTriggers agentId={aid} /> : null;
};

export default AgentTriggersPage;
