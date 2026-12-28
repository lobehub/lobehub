'use client';

import { Center, Flexbox } from '@lobehub/ui';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import DelayedFallback from '@/components/Skeleton/Delayed';
import { SkillContentSkeleton } from '@/components/Skeleton/SkillPage';
import {
  flattenSkillFiles,
  librarySkillMarkdown,
} from '@/features/SkillCenter/librarySkillContent';
import SkillViewer from '@/features/SkillViewer';
import { useToolStore } from '@/store/tool';

/** A library skill, read the way an agent's own skill is: `SKILL.md` and the files beside it. */
const LibrarySkillContent = ({ skillId }: { skillId: string }) => {
  const { t } = useTranslation('setting');
  const { data, error, revalidate } = useToolStore((s) => s.useFetchAgentSkillDetail)(skillId);
  const files = useMemo(
    () => flattenSkillFiles(data?.resourceTree, t('skillSync.noPreview')),
    [data?.resourceTree, t],
  );
  const skill = data?.skillDetail;

  if (!skill)
    return error ? (
      <Center flex={1}>
        <AsyncError error={error} variant={'block'} onRetry={() => void revalidate()} />
      </Center>
    ) : (
      <DelayedFallback>
        <SkillContentSkeleton />
      </DelayedFallback>
    );

  return (
    <Flexbox flex={1} style={{ minHeight: 0 }}>
      <SkillViewer
        content={librarySkillMarkdown(skill)}
        entityId={`library-skill:${skill.id}:${new Date(skill.updatedAt).getTime()}`}
        files={files}
        filesPosition={'start'}
      />
    </Flexbox>
  );
};

LibrarySkillContent.displayName = 'LibrarySkillContent';

export default LibrarySkillContent;
