'use client';

import { useParams } from 'react-router';

import { AgentTasksPage } from '@/features/AgentTasks';

const AgentScopedTasksRoute = () => {
  const { aid } = useParams<{ aid?: string }>();

  if (!aid) return null;

  // Switching agents stays on this route: work still running for one agent must not land on the next.
  return <AgentTasksPage agentId={aid} key={aid} />;
};

export default AgentScopedTasksRoute;
