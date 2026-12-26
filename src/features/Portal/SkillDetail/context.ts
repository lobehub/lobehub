import { createContext, use } from 'react';

import type { PortalSkillState } from './usePortalSkillState';

export const PortalSkillContext = createContext<PortalSkillState | null>(null);

export const usePortalSkill = (): PortalSkillState => {
  const value = use(PortalSkillContext);
  if (!value) throw new Error('usePortalSkill must be used in the SkillDetail Wrapper');

  return value;
};
