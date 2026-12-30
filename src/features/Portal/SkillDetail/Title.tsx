'use client';

import { Flexbox, Icon } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';

import { ICON_SIZE } from '@/const/iconSize';
import AgentOwnedSkillDetailHeader from '@/features/AgentOwnedSkillModal/DetailHeader';

import { usePortalSkill } from './context';

const Title = () => {
  const { agentId, name = '', skillId, title } = usePortalSkill();

  return (
    <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 0 }}>
      <Icon icon={SkillsIcon} size={ICON_SIZE.md} />
      <AgentOwnedSkillDetailHeader
        agentId={agentId ?? ''}
        fallbackTitle={name}
        knownTitle={title}
        skillId={skillId}
      />
    </Flexbox>
  );
};

export default Title;
