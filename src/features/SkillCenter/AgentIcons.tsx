'use client';

import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';

import LocalAgentIcon from './LocalAgentIcon';
import type { SkillCardData } from './skillCards';
import type { Assistant } from './useAssistants';
import { localAgentName } from './useSkillCenter';

const MAX_ASSISTANTS = 2;

/** Who has a skill, as icons; the names are in the tooltip. */
const AgentIcons = ({
  agents,
  assistantIds,
  assistants,
}: Pick<SkillCardData, 'agents' | 'assistantIds'> & { assistants: Assistant[] }) => {
  const { t } = useTranslation('setting');
  const local = agents.filter(({ on }) => on);
  const helped = assistants.filter(({ id }) => assistantIds.includes(id));
  if (local.length + helped.length === 0) return null;

  const names = [
    ...local.map(({ id }) => localAgentName(id)),
    ...helped.map(({ name }) => name),
  ].join(', ');
  const label = t('skillCenter.access.usedBy', { names });

  return (
    <Flexbox
      horizontal
      align={'center'}
      aria-label={label}
      flex={'none'}
      gap={5}
      role={'img'}
      title={label}
    >
      {local.map(({ id }) => (
        <LocalAgentIcon id={id} key={id} />
      ))}
      {helped.slice(0, MAX_ASSISTANTS).map(({ avatar, backgroundColor, id, name }) => (
        <AgentAvatar
          agentId={id}
          avatar={avatar}
          background={backgroundColor}
          key={id}
          name={name}
          shape={'circle'}
          size={18}
        />
      ))}
      {helped.length > MAX_ASSISTANTS && (
        <Text fontSize={11} type={'secondary'}>
          +{helped.length - MAX_ASSISTANTS}
        </Text>
      )}
    </Flexbox>
  );
};

AgentIcons.displayName = 'SkillAgentIcons';

export default AgentIcons;
