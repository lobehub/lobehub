'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import AgentAvatar from '@/components/AgentAvatar';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';

import AgentSkillsView from './AgentSkillsView';
import { useAssistants, useOwnSkills } from './useAssistants';
import { useSkillAccess } from './useSkillCenter';

/** The skills one assistant uses: the ones it wrote, and the library's (`/skills/agent/:agentId`). */
const AssistantPage = () => {
  const { t } = useTranslation('setting');
  const { agentId = '' } = useParams<{ agentId: string }>();
  const assistant = useAssistants().find(({ id }) => id === agentId);
  const { data: own, isLoading } = useOwnSkills();
  const { setAssistant } = useSkillAccess();

  if (!assistant)
    return isLoading ? (
      <RouteLoading />
    ) : (
      <Center flex={1} height={'100%'}>
        <Empty description={t('skillCenter.empty.noAssistant')} icon={SkillsIcon} />
      </Center>
    );

  const { avatar, backgroundColor, id, name } = assistant;
  return (
    <AgentSkillsView
      assistant={assistant}
      desc={t('skillCenter.fromLibrary.assistant')}
      has={({ assistantIds }) => assistantIds.includes(id)}
      id={id}
      key={id}
      name={name}
      own={own?.filter((skill) => skill.agentId === id)}
      icon={
        <AgentAvatar
          agentId={id}
          avatar={avatar}
          background={backgroundColor}
          name={name}
          size={22}
        />
      }
      onSwitch={(card, on) => setAssistant(card, id, on)}
    />
  );
};

AssistantPage.displayName = 'AssistantSkillsPage';

export default AssistantPage;
