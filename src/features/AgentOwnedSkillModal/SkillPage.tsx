'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import Loading from '@/components/Loading/CircleLoading';
import { assistantPath, SKILL_PARAM } from '@/features/SkillCenter/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { useLocateAgentOwnedSkill } from './useLocateAgentOwnedSkill';

/**
 * One of an agent's own skills by its id alone (`/skills/:id`): the link a
 * `createSkill` / `updateSkill` result hands out. It opens the skill beside the
 * other skills of the agent that wrote it.
 */
const AgentOwnedSkillPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const { data, error } = useLocateAgentOwnedSkill(id);
  const agentId = data?.agentId;

  useEffect(() => {
    if (agentId && id)
      navigate(`${assistantPath(agentId)}?${SKILL_PARAM}=${encodeURIComponent(id)}`, {
        replace: true,
      });
  }, [agentId, id, navigate]);

  if (!id || error)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
      </Center>
    );
  return <Loading />;
});

AgentOwnedSkillPage.displayName = 'AgentOwnedSkillPage';

export default AgentOwnedSkillPage;
