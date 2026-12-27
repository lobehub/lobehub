'use client';

import { memo } from 'react';
import { useParams } from 'react-router';

import AgentDeliveriesPage from '@/business/client/AgentDeliveriesPage';

const AgentDeliveriesRoute = memo(() => {
  const { aid } = useParams<{ aid: string }>();

  return <AgentDeliveriesPage agentId={aid} />;
});

export default AgentDeliveriesRoute;
