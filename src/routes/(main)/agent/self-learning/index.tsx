'use client';

import { memo } from 'react';
import { useParams } from 'react-router';

import SelfLearning from '@/features/SelfLearning';
import SelfLearningSurfaceGate from '@/features/SelfLearning/SurfaceGate';

const AgentSelfLearningPage = memo(() => {
  const { aid } = useParams<{ aid?: string }>();

  // Switching agents stays on this route: work still running for one agent must not land on the next.
  return (
    <SelfLearningSurfaceGate>
      <SelfLearning key={aid} />
    </SelfLearningSurfaceGate>
  );
});

export default AgentSelfLearningPage;
