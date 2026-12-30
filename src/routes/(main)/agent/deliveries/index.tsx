'use client';

import { memo } from 'react';
import { useParams } from 'react-router';

import AgentDeliveriesPage from '@/business/client/AgentDeliveriesPage';

const AgentDeliveriesRoute = memo(() => {
  const { aid } = useParams<{ aid: string }>();

  // Switching agents stays on this route: a delivery opened for one agent must not stay open on the next.
  return <AgentDeliveriesPage agentId={aid} key={aid} />;
});

export default AgentDeliveriesRoute;
