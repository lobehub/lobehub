'use client';

import { memo } from 'react';
import { useParams } from 'react-router';

import CreateDomainPage from '@/features/SelfLearning/CreateDomainPage';
import SelfLearningSurfaceGate from '@/features/SelfLearning/SurfaceGate';

const AgentSelfLearningCreatePage = memo(() => {
  const { aid } = useParams<{ aid?: string }>();

  // Switching agents stays on this route: work still running for one agent must not land on the next.
  return (
    <SelfLearningSurfaceGate>
      <CreateDomainPage key={aid} />
    </SelfLearningSurfaceGate>
  );
});

AgentSelfLearningCreatePage.displayName = 'AgentSelfLearningCreatePage';

export default AgentSelfLearningCreatePage;
