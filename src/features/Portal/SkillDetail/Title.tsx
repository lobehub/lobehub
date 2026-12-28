'use client';

import { Flexbox } from '@lobehub/ui';

import AgentOwnedSkillDetailHeader from '@/features/AgentOwnedSkillModal/DetailHeader';

import { usePortalSkill } from './context';

const Title = () => {
  const { agentId, name = '', skillId, title, viewStore } = usePortalSkill();

  return (
    <Flexbox flex={1} style={{ minWidth: 0 }}>
      <AgentOwnedSkillDetailHeader
        agentId={agentId ?? ''}
        fallbackTitle={name}
        knownTitle={title}
        skillId={skillId}
        viewStore={viewStore}
      />
    </Flexbox>
  );
};

export default Title;
