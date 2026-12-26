'use client';

import {
  LOCAL_SKILL_AGENTS,
  type LocalSkillAgentId,
} from '@lobechat/heterogeneous-agents/localSkillAgents';
import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { ICON_SIZE } from '@/const/iconSize';

import AgentSkillsView from './AgentSkillsView';
import LocalAgentIcon from './LocalAgentIcon';
import { hasAgent, type SkillCardData } from './skillCards';
import { localAgentName, useSkillAccess, useSkillCenter } from './useSkillCenter';

/** The skills one agent on this computer reads (`/skills/computer/:agent`). */
const LocalAgentPage = () => {
  const { t } = useTranslation('setting');
  const { agent = '' } = useParams<{ agent: string }>();
  const { localAgents, sync } = useSkillCenter();
  const { setLocalAgent } = useSkillAccess();
  const known = LOCAL_SKILL_AGENTS.find(({ id }) => id === agent);

  if (!known || !sync.available || (sync.snapshot && !localAgents.includes(known.id)))
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('skillCenter.empty.noAgent')} icon={SkillsIcon} />
      </Center>
    );

  const id: LocalSkillAgentId = known.id;
  const lockedReason = ({ agents }: SkillCardData) => {
    const other = agents.find((item) => item.id === id)?.lockedBy;
    return other && t('skillCenter.access.reads', { name: localAgentName(other) });
  };

  return (
    <AgentSkillsView
      desc={t('skillCenter.fromLibrary.local', { path: `~/${known.skillsDir}` })}
      has={(card) => hasAgent(card, id)}
      icon={<LocalAgentIcon id={id} size={ICON_SIZE.lg} />}
      id={id}
      key={id}
      lockedReason={lockedReason}
      name={known.name}
      onSwitch={(card, on) => setLocalAgent([card], id, on)}
    />
  );
};

LocalAgentPage.displayName = 'LocalAgentSkillsPage';

export default LocalAgentPage;
