'use client';

import { Center, Empty } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';

import Loading from '@/components/Loading/CircleLoading';
import SkillPageSkeleton from '@/components/Skeleton/SkillPage';
import { SKILL_SYNC_PATH } from '@/features/SkillSync/skillSyncView';
import { useSkillSections } from '@/features/SkillSync/useSkillSections';
import { useSkillSync } from '@/features/SkillSync/useSkillSync';

import { useSkillItems } from './Sidebar/useSkillItems';

/**
 * The bare `/skills` (the sidebar's Skills entry): opens the first skill the
 * sidebar lists, the sync page while only this computer has some, or says there
 * is none yet.
 */
const SkillIndexPage = memo(() => {
  const { t } = useTranslation('chat');
  const { error, items } = useSkillItems();
  const sections = useSkillSections();
  const sync = useSkillSync();

  // Relative, so `/:workspaceSlug/skills` stays in its space.
  // The skeleton covers the time its page takes to load.
  const open = (path: string) => (
    <>
      <Navigate replace to={path.replace('/skills/', '')} />
      <SkillPageSkeleton />
    </>
  );
  const [skill] = sections.library;
  if (skill) return open(`/skills/library/${skill.id}`);
  if (sections.isLoading) return <Loading />;

  if (items && items.length > 0) return open(`/skills/${items[0].id}`);
  if (sync.snapshot?.entries.length) return open(SKILL_SYNC_PATH);
  if ((!items && !error) || (sync.available && !sync.snapshot && !sync.error)) return <Loading />;

  return (
    <Center flex={1} height={'100%'}>
      <Empty
        icon={SkillsIcon}
        description={t(
          error || sections.error
            ? 'agentOwnedSkill.sidebar.loadError'
            : 'agentOwnedSkill.sidebar.empty',
        )}
      />
    </Center>
  );
});

SkillIndexPage.displayName = 'SkillIndexPage';

export default SkillIndexPage;
