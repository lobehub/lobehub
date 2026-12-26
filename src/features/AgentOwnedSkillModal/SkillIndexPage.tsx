'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';

import Loading from '@/components/Loading/CircleLoading';

import { useSkillItems } from './Sidebar/useSkillItems';

/**
 * The bare `/skills` (the sidebar's Skills entry): opens the first skill the
 * sidebar lists, or says there is none yet.
 */
const SkillIndexPage = memo(() => {
  const { t } = useTranslation('chat');
  const { error, items } = useSkillItems();

  if (error)
    return (
      <Center flex={1} height={'100%'}>
        <Empty description={t('agentOwnedSkill.sidebar.loadError')} icon={SkillsIcon} />
      </Center>
    );
  if (!items) return <Loading />;
  // Relative, so `/:workspaceSlug/skills` stays in its space.
  if (items.length > 0) return <Navigate replace to={items[0].id} />;

  return (
    <Center flex={1} height={'100%'}>
      <Empty description={t('agentOwnedSkill.sidebar.empty')} icon={SkillsIcon} />
    </Center>
  );
});

SkillIndexPage.displayName = 'SkillIndexPage';

export default SkillIndexPage;
