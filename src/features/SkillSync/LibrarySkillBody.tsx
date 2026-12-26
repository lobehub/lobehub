'use client';

import type { SkillItem, SkillResourceTreeNode } from '@lobechat/types';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import SkillViewer from '@/features/SkillViewer';

import { flattenSkillFiles, librarySkillMarkdown } from './librarySkillContent';

interface LibrarySkillBodyProps {
  resourceTree?: SkillResourceTreeNode[];
  skill: SkillItem;
}

/** A library skill, read-only. */
const LibrarySkillBody = ({ resourceTree, skill }: LibrarySkillBodyProps) => {
  const { t } = useTranslation('setting');
  const files = useMemo(
    () => flattenSkillFiles(resourceTree, t('skillSync.noPreview')),
    [resourceTree, t],
  );

  return (
    <SkillViewer
      content={librarySkillMarkdown(skill)}
      entityId={`library-skill:${skill.id}:${new Date(skill.updatedAt).getTime()}`}
      files={files}
      filesPosition={'start'}
      key={skill.id}
    />
  );
};

LibrarySkillBody.displayName = 'LibrarySkillBody';

export default LibrarySkillBody;
