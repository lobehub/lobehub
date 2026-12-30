import type { PortalMoreMenuConfig } from '@/features/Portal/components/PortalMoreMenu/types';

import { usePortalShareUrl } from '../components/PortalMoreMenu/shareUrl';
import { usePortalSkill } from './context';

export const useSkillDetailMoreMenu = (): PortalMoreMenuConfig | undefined => {
  const { skillId } = usePortalSkill();
  const copyLink = usePortalShareUrl(`/skills/${skillId}`);

  return { copyId: skillId, copyLink };
};
