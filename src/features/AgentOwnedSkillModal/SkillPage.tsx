'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';

import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { skillLocationPath } from '@/features/SkillCenter/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { useLocateSkill } from './useLocateSkill';

/**
 * A skill by its id alone (`/skills/:id`): the link `createSkill` / `updateSkill`
 * and `lh skill` hand out. An agent's own skill opens beside the other skills of
 * that agent, any other one in the library.
 */
const SkillPage = memo(() => {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const { data, error } = useLocateSkill(id);
  const target = data && skillLocationPath(data);

  useEffect(() => {
    if (target) navigate(target, { replace: true });
  }, [navigate, target]);

  if (!id || error)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('agentOwnedSkill.detail.notFound')} icon={SkillsIcon} />
      </Center>
    );
  return <RouteLoading />;
});

SkillPage.displayName = 'SkillPage';

export default SkillPage;
