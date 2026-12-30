import { useCallback } from 'react';

import { type SkillListItem, SkillRowActions } from '@/features/SkillsList';

/** Row actions for project and device skills: they are files, so preview only. */
export const useProjectSkillRowActions = (onPreviewSkill: (item: SkillListItem) => void) =>
  useCallback(
    (item: SkillListItem) => <SkillRowActions onPreview={() => onPreviewSkill(item)} />,
    [onPreviewSkill],
  );
