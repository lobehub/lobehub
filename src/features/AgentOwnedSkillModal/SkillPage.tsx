'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import Loading from '@/components/Loading/CircleLoading';
import { useClientDataSWR } from '@/libs/swr';
import { agentSkillService } from '@/services/skill';

import AgentOwnedSkillPageBody from './SkillPageBody';

/**
 * One of an agent's own skills on a page of its own (`/skills/:id`): the link a
 * `createSkill` / `updateSkill` result hands out. The id alone finds the owning
 * agent, then the page shows what the detail modal shows.
 */
const AgentOwnedSkillPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation('chat');
  const { data, error } = useClientDataSWR(id ? ['agent-owned-skill-locate', id] : null, () =>
    agentSkillService.locateAgentOwned(id!),
  );

  if (!id || error)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
      </Center>
    );
  if (!data) return <Loading />;

  return (
    <AgentOwnedSkillPageBody agentId={data.agentId} fallbackTitle={data.name} skillId={data.id} />
  );
});

AgentOwnedSkillPage.displayName = 'AgentOwnedSkillPage';

export default AgentOwnedSkillPage;
