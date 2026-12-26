import { usePermission } from '@/hooks/usePermission';
import { useResourceManageableChecker } from '@/hooks/useResourceManageable';

import { deletePlaces } from './deletePlaces';
import { openDeleteSkillsModal } from './DeleteSkillsModal';
import type { SkillCardData } from './skillCards';

/** Opens the delete dialog for these skills; nothing when there is no place to delete from. */
export const useDeleteSkills = (cards: SkillCardData[], onDeleted: () => void) => {
  const { allowed } = usePermission('edit_own_content');
  const isManageable = useResourceManageableChecker();
  const places = deletePlaces(cards, ({ userId }) => allowed && isManageable(userId));
  if (places.length === 0) return;
  return () =>
    openDeleteSkillsModal({ onDeleted, places, titles: cards.map(({ title }) => title) });
};
