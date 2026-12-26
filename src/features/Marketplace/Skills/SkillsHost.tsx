import type { SkillListItem } from '@lobechat/types';
import { createContext, type ReactNode, use } from 'react';

/**
 * A page other than the Marketplace that shows this catalog, and what it does differently:
 * the Skills area asks who gets a skill before it is installed.
 */
export interface SkillsHost {
  /** Who the skills of a repository go to, beside the button that adds them. */
  githubTargets?: ReactNode;
  onGithubImported: (skills: SkillListItem[]) => Promise<unknown>;
  /** A skill that is already in the library. */
  openLibrarySkill: (id: string) => void;
  /** A Market skill, installed or not. */
  openSkill: (identifier: string) => void;
}

const SkillsHostContext = createContext<SkillsHost | null>(null);

export const SkillsHostProvider = SkillsHostContext;

export const useSkillsHost = () => use(SkillsHostContext);
