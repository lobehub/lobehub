'use client';

import { Flexbox } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { memo } from 'react';

import ToolAuthAlert from '@/features/Conversation/AgentWelcome/ToolAuthAlert';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';

import AgentInfo from './AgentInfo';
import ConnectLocalComputerHint from './ConnectLocalComputerHint';
import OpeningQuestions from './OpeningQuestions';
import StagedProjectHint from './StagedProjectHint';
import { useWelcomeExtra } from './WelcomeExtraContext';

const AgentHome = memo(() => {
  const openingQuestions = useAgentStore(agentSelectors.openingQuestions, isEqual);
  const extra = useWelcomeExtra();

  return (
    <>
      <Flexbox flex={1} />
      <Flexbox gap={32} style={{ paddingBottom: 'max(4vh, 16px)' }} width={'100%'}>
        <Flexbox gap={16}>
          <AgentInfo />
          <StagedProjectHint />
          <ConnectLocalComputerHint />
        </Flexbox>
        {extra}
        {openingQuestions.length > 0 && <OpeningQuestions questions={openingQuestions} />}
        <ToolAuthAlert />
      </Flexbox>
    </>
  );
});

export default AgentHome;
